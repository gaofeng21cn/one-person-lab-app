# App-Owned Packages & External Capability Boundaries

Following OPL Portfolio domain consolidation (`opl.package.v2`), independently installable capability Packages live in their dedicated domain owner repositories rather than in-tree source subtrees under `packages/`.

- **Software Center Admission & Catalog Source**: [`../contracts/app-software-catalog-source.json`](../contracts/app-software-catalog-source.json)
- **Plugin & Extension Composition Taxonomy**: [`../contracts/app-plugin-composition-taxonomy.json`](../contracts/app-plugin-composition-taxonomy.json)
- **Unified Product Profile**: [`../contracts/app-product-profile.json`](../contracts/app-product-profile.json)

| Component | Source Location | Delivery |
| --- | --- | --- |
| Domain & Utility Capability Packages (`opl.package.v2`) | Dedicated owner repositories registered in [`app-software-catalog-source.json`](../contracts/app-software-catalog-source.json) | Published as immutable GHCR OCI packages and projected into Software Center / Codex carrier |
| Studio Host/Client Plugins | `opl-studio/plugins/<plugin-id>/` | Published through the Studio plugin channel and resolved by [`app-product-profile.json`](../contracts/app-product-profile.json) |
| AppWebEntry Boot Shell | `opl-studio/src/main.tsx` and carrier files | Built directly into the 5-platform App/Shell release ([`app-five-platform-packaging-ssot.json`](../contracts/app-five-platform-packaging-ssot.json)) |
