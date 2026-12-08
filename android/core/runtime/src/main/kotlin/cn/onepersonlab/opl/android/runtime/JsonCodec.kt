package cn.onepersonlab.opl.android.runtime

import java.math.BigDecimal
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

internal class JsonWireException(message: String) : IllegalArgumentException(message)

internal fun wireCheck(condition: Boolean, message: String = "Invalid JSON data") {
    if (!condition) throw JsonWireException(message)
}

internal fun strictUtf8(bytes: ByteArray): String = try {
    Charsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
        .decode(ByteBuffer.wrap(bytes)).toString()
} catch (_: java.nio.charset.CharacterCodingException) {
    throw JsonWireException("Invalid UTF-8")
}

sealed interface JsonValue {
    data class Object(val fields: Map<String, JsonValue>) : JsonValue
    data class Array(val values: List<JsonValue>) : JsonValue
    data class StringValue(val value: String) : JsonValue
    data class Number(val value: BigDecimal) : JsonValue {
        constructor(value: Long) : this(BigDecimal.valueOf(value))
        init {
            wireCheck(value.toDouble().isFinite(), "Non-finite JSON number")
        }
    }
    data class Bool(val value: Boolean) : JsonValue
    data object Null : JsonValue

    operator fun get(key: String): JsonValue? = (this as? Object)?.fields?.get(key)
    val string: String? get() = (this as? StringValue)?.value
    val boolean: Boolean? get() = (this as? Bool)?.value
}

internal object JsonCodec {
    const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
    const val MAX_MESSAGE_BYTES = 4 * 1024 * 1024
    const val MAX_DEPTH = 64

    fun decode(bytes: ByteArray, maximum: Int = MAX_MESSAGE_BYTES): JsonValue {
        wireCheck(bytes.size <= maximum, "JSON size limit exceeded")
        return Scanner(strictUtf8(bytes)).document()
    }

    fun encode(value: JsonValue, maximum: Int = MAX_MESSAGE_BYTES): ByteArray {
        val bytes = buildString { write(value, 0) }.toByteArray(Charsets.UTF_8)
        wireCheck(bytes.size <= maximum, "JSON size limit exceeded")
        return bytes
    }

    fun integer(value: JsonValue?, minimum: Long = 0, maximum: Long = MAX_SAFE_INTEGER): Long {
        val number = (value as? JsonValue.Number)?.value ?: throw JsonWireException("Expected safe integer")
        wireCheck(number.signum() >= 0 && number <= BigDecimal.valueOf(MAX_SAFE_INTEGER))
        val result = try {
            number.longValueExact()
        } catch (_: ArithmeticException) {
            throw JsonWireException("Expected safe integer")
        }
        wireCheck(result in minimum..maximum)
        return result
    }

    private fun StringBuilder.write(value: JsonValue, depth: Int) {
        wireCheck(depth <= MAX_DEPTH, "JSON nesting limit exceeded")
        when (value) {
            is JsonValue.Object -> {
                wireCheck(depth < MAX_DEPTH)
                append('{')
                value.fields.entries.forEachIndexed { index, (key, child) ->
                    if (index > 0) append(',')
                    quoted(key)
                    append(':')
                    write(child, depth + 1)
                }
                append('}')
            }
            is JsonValue.Array -> {
                wireCheck(depth < MAX_DEPTH)
                append('[')
                value.values.forEachIndexed { index, child ->
                    if (index > 0) append(',')
                    write(child, depth + 1)
                }
                append(']')
            }
            is JsonValue.StringValue -> quoted(value.value)
            is JsonValue.Number -> append(value.value.toString())
            is JsonValue.Bool -> append(value.value)
            JsonValue.Null -> append("null")
        }
    }

    private fun StringBuilder.quoted(value: String) {
        validateSurrogates(value)
        append('"')
        for (char in value) {
            when (char) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> if (char < ' ') append("\\u%04x".format(char.code)) else append(char)
            }
        }
        append('"')
    }

    private class Scanner(private val input: String) {
        private var offset = 0

        fun document(): JsonValue {
            val result = value(0)
            whitespace()
            wireCheck(offset == input.length, "Trailing JSON tokens")
            return result
        }

        private fun value(depth: Int): JsonValue {
            whitespace()
            return when (peek()) {
                '{', '[' -> {
                    wireCheck(depth < MAX_DEPTH, "JSON nesting limit exceeded")
                    if (peek() == '{') readObject(depth) else readArray(depth)
                }
                '"' -> JsonValue.StringValue(readString())
                't' -> literal("true", JsonValue.Bool(true))
                'f' -> literal("false", JsonValue.Bool(false))
                'n' -> literal("null", JsonValue.Null)
                '-', in '0'..'9' -> readNumber()
                else -> throw JsonWireException("Invalid JSON token")
            }
        }

        private fun readObject(depth: Int): JsonValue.Object {
            expect('{')
            whitespace()
            val fields = linkedMapOf<String, JsonValue>()
            if (!take('}')) {
                do {
                    whitespace()
                    val key = readString()
                    wireCheck(key !in fields, "Duplicate JSON object key")
                    whitespace()
                    expect(':')
                    fields[key] = value(depth + 1)
                    whitespace()
                } while (take(','))
                expect('}')
            }
            return JsonValue.Object(fields)
        }

        private fun readArray(depth: Int): JsonValue.Array {
            expect('[')
            whitespace()
            val values = mutableListOf<JsonValue>()
            if (!take(']')) {
                do {
                    values.add(value(depth + 1))
                    whitespace()
                } while (take(','))
                expect(']')
            }
            return JsonValue.Array(values)
        }

        private fun readString(): String {
            expect('"')
            val result = buildString {
                while (!take('"')) {
                    val char = peek()
                    wireCheck(char >= ' ', "Invalid JSON string")
                    offset++
                    append(if (char == '\\') escape() else char)
                }
            }
            validateSurrogates(result)
            return result
        }

        private fun escape(): Char {
            val char = peek()
            offset++
            return when (char) {
                '"', '\\', '/' -> char
                'b' -> '\b'
                'f' -> '\u000c'
                'n' -> '\n'
                'r' -> '\r'
                't' -> '\t'
                'u' -> {
                    wireCheck(input.length - offset >= 4, "Truncated Unicode escape")
                    var code = 0
                    repeat(4) {
                        val next = input[offset++]
                        val digit = when (next) {
                            in '0'..'9' -> next - '0'
                            in 'a'..'f' -> next - 'a' + 10
                            in 'A'..'F' -> next - 'A' + 10
                            else -> throw JsonWireException("Invalid Unicode escape")
                        }
                        code = (code shl 4) or digit
                    }
                    code.toChar()
                }
                else -> throw JsonWireException("Invalid JSON escape")
            }
        }

        private fun readNumber(): JsonValue.Number {
            val start = offset
            take('-')
            if (!take('0')) digits()
            if (take('.')) digits()
            if (take('e') || take('E')) {
                if (!take('+')) take('-')
                digits()
            }
            return try {
                JsonValue.Number(BigDecimal(input.substring(start, offset)))
            } catch (_: NumberFormatException) {
                throw JsonWireException("Invalid JSON number")
            }
        }

        private fun digits() {
            val start = offset
            while (peek() in '0'..'9') offset++
            wireCheck(offset > start, "Expected JSON digits")
        }

        private fun literal(token: String, value: JsonValue): JsonValue {
            wireCheck(input.startsWith(token, offset), "Invalid JSON literal")
            offset += token.length
            return value
        }

        private fun whitespace() {
            while (peek() in " \t\r\n") offset++
        }

        private fun peek(): Char = input.getOrElse(offset) { '\u0000' }

        private fun take(char: Char): Boolean {
            if (peek() != char) return false
            offset++
            return true
        }

        private fun expect(char: Char) = wireCheck(take(char), "Invalid JSON syntax")
    }
}

private fun validateSurrogates(value: String) {
    var index = 0
    while (index < value.length) {
        val char = value[index++]
        if (Character.isHighSurrogate(char)) {
            wireCheck(index < value.length && Character.isLowSurrogate(value[index++]), "Unpaired surrogate")
        } else {
            wireCheck(!Character.isLowSurrogate(char), "Unpaired surrogate")
        }
    }
}
