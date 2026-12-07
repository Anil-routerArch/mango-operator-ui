# Mango Cloud MDU UI — Dashboard Requirements

**Document status:** Phase 1 planned requirement draft (pending approval)
**Version:** 0.1
**Date:** 07 December 2026
**Phase:** Phase 1
**Companion document:** `Dashboard_Specification.md`

---

## 1. Purpose

This document defines the product and functional requirements for the Mango Cloud **Dashboard** module in `mango-operator-ui`. Its approved content is also consolidated into `Phase_1_Requirement.md`; this focused copy is retained for module-level review prior to UI and backend implementation.

The Dashboard provides the authorized cross-Property operational starting point in which operators can:

1. Monitor current Device connectivity (`Online`, `Offline`, `Unknown`) and sanity measurement coverage across all authorized locations or a selected Property/Venue scope.
2. Inspect live Wi-Fi client associations by frequency band (`2.4 GHz`, `5 GHz`, `6 GHz`) and identify the busiest Properties and Venues by connected clients.
3. Identify direct authorized Properties and Venues requiring attention (`Offline` or `Unknown` connectivity) and jump directly into scoped troubleshooting.
4. Track device-wise X.509 certificate expirations (expired and upcoming) using factual OWGW certificate timestamps without invented warning thresholds.

Required backend aggregation contracts and proposed `mango-mdu-service` API additions are defined in the companion technical specification (`Dashboard_Specification.md`) and will be delivered in a subsequent backend PR.

---

## 2. Scope

### 2.1 In Scope (Required for Phase 1 Dashboard Delivery)

- Authorized scope selector covering **All authorized locations** as well as any authorized Property or nested Venue
- Headline KPI metric strip (**Total Devices**, **Online**, **Offline**, **Unknown**, **Affected Locations**) with interactive attention issue filtering
- **Device Connectivity** breakdown (`Online`, `Offline`, `Unknown`) with quick navigation to the Devices inventory filtered by connectivity status
- **Monitoring Coverage** breakdown (`Status measured`, `Sanity measured`, `Sanity unavailable`, and snapshot freshness timestamp)
- **Connected Wi-Fi Clients** band distribution (`2.4 GHz`, `5 GHz`, `6 GHz`, total connected clients, and contributing online Devices)
- **Locations Requiring Attention** search, issue filter (`All issues`, `Offline`, `Unknown connectivity`), server-side pagination, and **Investigate** navigation into scoped Devices
- **Device Certificate Expiry** summary counters (`Known`, `Expired`, `Unavailable`), bounded initial list (5 most recently expired + 10 next upcoming expirations), incremental **Load more** pagination for both expired and upcoming lists, and **Open Device** navigation
- **Busiest Locations by Connected Clients** ranked table showing authorized locations with live connected clients, online AP ratios, per-band distribution bars/counts, incremental **Load more** pagination, and **Open Location** navigation
- Principal-isolated caching, automatic foreground polling (15 seconds) with manual refresh, and explicit loading, empty, stale, partial-data, scope-removed, and permission-denied states

### 2.2 Deferred or Dependent on Future Platform Capabilities

The following capabilities must not be implemented, mocked, or represented in Phase 1 Dashboard views until durable backend support exists:

- Historical connectivity or health trend charts (requires persisted timestamped observations in MDU/analytics storage)
- Recent connectivity event/activity feed and unstable-Device disconnect rankings (requires persisted Kafka event history)
- Invented Device health classifications ("Degraded", "Low sanity", "Healthy") or invented CPU/memory/temperature resource-pressure thresholds
- Invented certificate warning windows (e.g., classifying certificates expiring within 30 or 90 days as "Warning" or "Critical")
- Firmware upgrade compliance or rollout tracking (requires FMS catalog comparison)
- Traffic rate calculations derived from cumulative `rxBytes`/`txBytes` counters
- Firmware and hardware model distribution UI panels (backend summary schema may optionally include `firmware` and `models` distributions for future UI adoption)
- Real-time Dashboard WebSocket invalidation push notifications (15-second REST polling is required for Phase 1; coalesced WebSocket notifications may be added in a later iteration)

### 2.3 Out of Scope

- Fleet-wide unscoped analytics bypassing caller OWPROV authorization (such as OWGW's global `GET /api/v1/deviceDashboard`)
- Browser-side recursive hierarchy/device fetching or client-side fleet aggregation across 10,000–50,000 Devices
- Device or Property/Venue mutations directly from the Dashboard
- Client-level station troubleshooting or resident/subscriber management

---

## 3. Product & Source-of-Truth Principles

- **DSH-001:** OWPROV must remain the authoritative source for authorized Property/Venue hierarchy and Device ownership.
- **DSH-002:** OWGW (enriched by MDU's Kafka status cache) must remain the authoritative source for current Device connectivity, sanity measurement values, client association counts, and certificate expiry timestamps.
- **DSH-003:** MDU (`mango-mdu-service`) must compute all cross-scope Dashboard aggregations server-side over the intersection of the caller's authorized OWPROV inventory and OWGW status. The UI must never perform client-side fleet rollups.
- **DSH-004:** **"All authorized locations"** (`scopeType=all`) must strictly mean all scopes assigned and authorized to the current caller—never a platform-wide or unrestricted query.
- **DSH-005:** Connectivity must be classified exclusively into mutually exclusive states (**Online**, **Offline**, **Unknown**) such that `Total Devices = Online + Offline + Unknown`. Low or unavailable sanity must never be reclassified as a fourth connectivity state.
- **DSH-006:** Missing, stale, or unavailable telemetry must never be converted into `Offline`, `Healthy`, or authoritative zero counts.
- **DSH-007:** The Dashboard must never fabricate health scores, resource-pressure thresholds, certificate expiry warning windows, or historical trends.
- **DSH-008:** The Dashboard must never expose unauthorized parent Property names, identifiers, hierarchy paths, counts, or Device serials.
- **DSH-009:** All interactive Dashboard views must remain bounded and server-paginated so the Dashboard operates safely at 10,000–50,000 Device fleet scale.

---

## 4. Functional Requirements by UI Component

### 4.1 Scope Selector & Refresh Behavior

- **DSH-010:** The Dashboard must provide a scope selector populated exclusively from the caller's authorized structural hierarchy (`All authorized locations`, followed by authorized Properties and nested Venues).
- **DSH-011:** Selecting a Property or Venue must scope all Dashboard KPIs, connectivity counts, monitoring coverage, client bands, attention locations, certificate expirations, and busiest locations to that authorized scope and its authorized descendants.
- **DSH-012:** The Dashboard must support manual refresh and automatic foreground polling every 15 seconds (pausing when the browser tab is backgrounded).
- **DSH-013:** If a previously selected scope is omitted from a subsequent successful structural hierarchy refresh, the UI must halt summary queries for that scope, clear any retained extra paginated rows, and prompt the operator to select another authorized location rather than silently falling back to another scope.

### 4.2 Headline KPI Metrics (`DashboardMetrics`)

- **DSH-014:** The Dashboard must display a top KPI strip with five cards:
  1. **Total Devices** — authoritative count of assigned Devices in the selected scope (selecting resets the active attention issue filter to `All`).
  2. **Online** — count of reachable Devices and percentage of total Devices.
  3. **Offline** — count of unreachable Devices (clicking toggles the `Offline` attention filter).
  4. **Unknown** — count of Devices without current OWGW connectivity status (clicking toggles the `Unknown` attention filter).
  5. **Affected Locations** — count of direct authorized locations within the scope having at least one `Offline` or `Unknown` Device.

### 4.3 Device Connectivity & Monitoring Coverage (`DeviceConnectivity` & `MonitoringCoverage`)

- **DSH-015:** **Device Connectivity** must display a proportional stacked bar and numerical breakdown for **Online**, **Offline**, and **Unknown**, plus quick-action buttons for **Online** and **Offline** that pre-apply the corresponding status filter and navigate to the Devices workspace (`/devices`).
- **DSH-016:** **Monitoring Coverage** must factually report:
  - **Status measured** (`statusMeasuredFor / totalDevices` and percentage)
  - **Sanity measured** (online Devices reporting a valid 0–100 sanity score)
  - **Sanity unavailable** (online Devices without a valid sanity score, without labeling them degraded or unhealthy)
  - **Data freshness timestamp** (`asOf` or `generatedAt`)

### 4.4 Connected Wi-Fi Clients by Band (`ClientBands`)

- **DSH-017:** **Connected Wi-Fi Clients** must display total live client associations across online Devices with known status, broken down into **2.4 GHz**, **5 GHz**, and **6 GHz** (counts, proportional bar, and percentage shares), along with the count of contributing online Devices.
- **DSH-018:** Offline Devices must never contribute cached client association counts to Dashboard totals.
- **DSH-019:** Because OWGW reports client associations as non-nullable integers (where `0` may mean either zero clients or unavailable telemetry), the UI must not claim a client-telemetry coverage percentage.

### 4.5 Attention Filter Bar & Locations Requiring Attention (`AttentionLocations`)

- **DSH-020:** The Dashboard must provide a search input (300 ms debounced) matching location names and authorized parent paths, and an issue filter (`All issues`, `Offline`, `Unknown connectivity`).
- **DSH-021:** Attention search and issue filters must filter only the **Locations Requiring Attention** table and must never alter the headline KPIs, connectivity, coverage, client bands, certificates, or busiest locations.
- **DSH-022:** Each row in **Locations Requiring Attention** must display:
  - Location name and authorized parent path (`visiblePath` excluding any unauthorized ancestors)
  - Factual issue badges (`Offline · N`, `Unknown · M`)
  - Affected vs. total Devices (`affectedDevices / totalDevices`)
  - **Investigate** action navigating to `/properties/:scopeType/:scopeId/devices?availability=<primaryReason>`
- **DSH-023:** **Locations Requiring Attention** must be server-paginated (`pageIndex`, `pageSize`) with explicit page controls (`Page X of Y`).

### 4.6 Device Certificate Expiry (`CertificateExpiry`)

- **DSH-024:** **Device Certificate Expiry** must display scope-wide summary counters for **Known** (Devices with valid OWGW X.509 `NotAfter` timestamps), **Expired** (timestamps `<= now`), and **Unavailable** (missing/expired status record or invalid timestamp).
- **DSH-025:** The summary payload must remain bounded by returning at most **5** most recently expired Devices and **10** soonest upcoming expirations.
- **DSH-026:** Each row must display Device name and serial number, direct Location name and scope type (`Property` / `Venue`), factual expiry label (`Expired N day(s) ago` or `Expires in N day(s)`) with exact localized date/time, and an **Open Device** action navigating to `/devices?serial=<serialNumber>`.
- **DSH-027:** When additional expired or upcoming Devices exist beyond the initial summary preview, the UI must provide **Load more expired** and **Load more upcoming** actions backed by a dedicated paginated MDU endpoint (`GET /api/v1/dashboard/certificates`), showing remaining counts and deduplicating rows by serial number.
- **DSH-028:** The UI must not apply or display an invented "expiring soon" threshold (such as 30 or 90 days).

### 4.7 Busiest Locations by Connected Clients (`BusiestLocations`)

- **DSH-029:** **Busiest Locations by Connected Clients** must rank direct authorized Properties and Venues with at least one connected Wi-Fi client on online Devices descending by total connected clients.
- **DSH-030:** Locations with zero connected clients or only offline Devices must be excluded from the ranked busiest-locations list.
- **DSH-031:** Each row must display:
  - Location name and authorized parent path
  - Online vs. total Devices (`onlineDevices / totalDevices`)
  - Total connected clients
  - Proportional 3-band distribution bar (`2.4 GHz`, `5 GHz`, `6 GHz`) with exact per-band client counts
  - **Open Location** action navigating to `/properties/:scopeType/:scopeId/devices`
- **DSH-032:** The initial summary payload must return the total count of locations with connected clients plus a bounded top-10 preview; when additional locations exist, the UI must provide **Load more locations** backed by a dedicated paginated MDU endpoint (`GET /api/v1/dashboard/busiest-locations`).

---

## 5. Security, Data Quality & UI States

- **DSH-033:** All Dashboard summary and pagination queries must be keyed by the authenticated principal and current scope so cached data never leaks across users or sessions.
- **DSH-034:** Any authorization or not-found denial (`401`, `403`, `404`) from either the summary query or any **Load more** pagination request must immediately clear retained Dashboard data (including previously loaded extra pages) and render a fail-closed unavailable/access-denied state.
- **DSH-035:** When `dataQuality.state` is `partial` or `stale`, or when a background refresh fails while a previously authorized snapshot is retained, the UI must display a clear warning banner without discarding authoritative inventory counts.
- **DSH-036:** Changing scope, switching principal identity, or triggering manual refresh must reset all extra paginated certificate and busiest-location rows and cancel/ignore in-flight pagination responses from prior scopes.

---

## 6. Acceptance Criteria

1. An authorized operator can open **Dashboard**, view only authorized scopes/devices/locations, and switch scopes via the authorized structural selector without seeing unauthorized ancestor names or counts.
2. All five headline KPI cards, **Device Connectivity**, **Monitoring Coverage**, **Connected Wi-Fi Clients**, **Locations Requiring Attention**, **Device Certificate Expiry**, and **Busiest Locations by Connected Clients** render strictly factual MDU-aggregated data.
3. Clicking **Online** / **Offline** quick buttons, **Investigate**, **Open Device**, and **Open Location** navigates to the corresponding scoped Devices or Device workspace views.
4. Certificate expiry and busiest locations remain bounded in the summary response and support incremental **Load more** pagination when more records exist.
5. Authorization revocation (`401`/`403`/`404`) or scope removal immediately clears cached/paginated Dashboard data and prevents further unauthorized reads.
6. No unsupported history charts, resource-pressure classifications, low-sanity connectivity states, or certificate threshold warnings appear in the UI.
