package cn.onepersonlab.opl.android.runtime

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import java.io.Closeable
import java.io.File
import java.net.Inet4Address
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

/**
 * Synchronizes Android's active network DNS resolvers into bind-mounted `/etc/resolv.conf`
 * and `/etc/hosts` files so Node.js and CLI agents inside PRoot resolve hostnames cleanly on Wi-Fi/5G.
 */
class LocalRuntimeDnsSync(
    context: Context,
    private val etcDir: File,
    private val preferIpv4Only: Boolean = false,
    private val onNetworkChanged: (() -> Unit)? = null,
) : Closeable {
    private val connectivity = context.applicationContext.getSystemService(ConnectivityManager::class.java)
    private var registered = false
    private var lastNetwork: Network? = null
    private var sawInitialNetwork = false
    private var lastResolvContent: String? = null
    private val lock = Any()

    val resolvConfFile: File get() = File(etcDir, "resolv.conf")
    val hostsFile: File get() = File(etcDir, "hosts")

    private val callback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            val notify = synchronized(lock) {
                syncFromProperties(connectivity?.getLinkProperties(network))
                val changed = sawInitialNetwork && lastNetwork != network
                lastNetwork = network
                sawInitialNetwork = true
                changed
            }
            if (notify) {
                runCatching { onNetworkChanged?.invoke() }
            }
        }

        override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
            synchronized(lock) {
                syncFromProperties(linkProperties)
            }
        }

        override fun onLost(network: Network) {
            synchronized(lock) {
                if (lastNetwork == network) lastNetwork = null
            }
            syncNow()
        }
    }

    fun start() = synchronized(lock) {
        ensureStaticFiles()
        syncNow()
        lastNetwork = runCatching { connectivity?.activeNetwork }.getOrNull()
        sawInitialNetwork = true
        if (!registered && connectivity != null) {
            runCatching {
                connectivity.registerDefaultNetworkCallback(callback)
                registered = true
            }
        }
    }

    fun syncNow() = synchronized(lock) {
        ensureStaticFiles()
        val props = runCatching { connectivity?.getLinkProperties(connectivity.activeNetwork) }.getOrNull()
        syncFromProperties(props)
    }

    override fun close() = synchronized(lock) {
        lastNetwork = null
        sawInitialNetwork = false
        lastResolvContent = null
        if (registered && connectivity != null) {
            runCatching { connectivity.unregisterNetworkCallback(callback) }
            registered = false
        }
    }

    private fun ensureStaticFiles() {
        require(etcDir.mkdirs() || etcDir.isDirectory) { "Cannot prepare guest etc directory" }
        if (!hostsFile.exists()) {
            writeAtomic(hostsFile, "127.0.0.1 localhost\n::1 localhost\n")
        }
    }

    private fun syncFromProperties(properties: LinkProperties?) {
        val raw = properties?.dnsServers.orEmpty()
        val ipv4 = raw.filterIsInstance<Inet4Address>().mapNotNull { it.hostAddress }.distinct()
        val ipv6 = if (preferIpv4Only) emptyList() else raw.filter { it !is Inet4Address }.mapNotNull { it.hostAddress }.distinct()
        val servers = (ipv4 + ipv6 + FALLBACK_DNS).distinct().take(6)
        val content = buildString {
            servers.forEach { append("nameserver ").append(it).append('\n') }
            append("options timeout:2 attempts:2\n")
            if (preferIpv4Only) append("options no-aaaa\n")
        }
        if (content == lastResolvContent && resolvConfFile.isFile) return
        writeAtomic(resolvConfFile, content)
        lastResolvContent = content
    }

    private fun writeAtomic(target: File, text: String) {
        val temp = File(etcDir, ".${target.name}.${UUID.randomUUID()}")
        try {
            temp.writeText(text, Charsets.US_ASCII)
            Files.move(
                temp.toPath(),
                target.toPath(),
                StandardCopyOption.REPLACE_EXISTING,
                StandardCopyOption.ATOMIC_MOVE,
            )
        } finally {
            temp.delete()
        }
    }

    private companion object {
        val FALLBACK_DNS = listOf("1.1.1.1", "8.8.8.8")
    }
}
