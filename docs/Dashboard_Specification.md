# Mango Cloud MDU UI — Dashboard Technical Specification

## Document Metadata

| Attribute | Value |
|---|---|
| **Document version** | 0.1.0 |
| **Status** | Planned Phase 1 specification (implementation pending approval) |
| **Date** | 07 December 2026 |
| **Target UI** | `mango-operator-ui` (`src/pages/Dashboard`, `src/api/dashboard.ts`) |
| **Proposed aggregation service** | `mango-mdu-service` (backend PR to follow) |
| **Authoritative hierarchy/inventory service** | OWPROV |
| **Authoritative current Device-state service** | OWGW |
| **Companion product document** | `Dashboard_Requirement.md` |

---

## 1. Purpose, Delivery Sequencing, and Normative Language

This document specifies the planned **Dashboard** module for `mango-operator-ui` and the **proposed** `mango-mdu-service` REST contracts required to power it. Its approved content is also consolidated as **Part 6** of `Phase_1_Specification.md`; this focused copy is retained for module-level review.

> [!IMPORTANT]
> **Documentation-First Sequencing:**
> This specification defines the UI behavior and backend API contracts **prior to code PR acceptance**. Both the UI implementation (`mango-operator-ui`) and the new Dashboard endpoints (`mango-mdu-service`) are tracked as planned deliverables; the three MDU Dashboard endpoints below are labeled **Proposed** and will be introduced in a separate `mango-mdu-service` backend PR.

The terms **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are normative. Every API referenced in this document is labeled as one of:

- **Existing:** Verified in the current service implementation.
- **Proposed:** Must be introduced in a subsequent backend PR before the UI Dashboard feature is complete.
- **Deferred:** Requires new persistent storage or platform capabilities outside Phase 1.

---

## 2. Architecture and Source-of-Truth Boundaries

```text
                         +-------------------------------+
                         | mango-operator-ui             |
                         | DashboardPage & subcomponents |
                         +---------------+---------------+
                                         |
          +------------------------------+------------------------------+
          |                                                             |
          | Existing structural tree                                    | Proposed Dashboard summary & pagination
          | GET /api/v1/properties/tree                                 | GET /api/v1/dashboard/summary
          |                                                             | GET /api/v1/dashboard/certificates
          v                                                             | GET /api/v1/dashboard/busiest-locations
+-----------------------------------------------------------------------+
| mango-mdu-service                                                     |
| • Strict fresh OWPROV authorization projection (no stale bypass)      |
| • Authorized serial intersection & direct-assignment scope indexing   |
| • Shared OWGW + Kafka status cache (60s fresh / 120s max stale)       |
| • Server-side aggregation, deterministic sorting, offset pagination   |
+-------------------+-----------------------------------+---------------+
                    |                                   |
                    v                                   v
      +---------------------------+       +---------------------------+
      | OWPROV                    |       | OWGW & Kafka Topics       |
      | • Entity/Venue hierarchy  |       | • deviceWithStatus=true   |
      | • Authorized InventoryTag |       | • connection/state/health |
      +---------------------------+       +---------------------------+
```

### 2.1 Architectural Rules

1. **No Client-Side Fleet Fan-Out:** The Dashboard UI MUST NOT call `usePropertyPortfolio`, `usePropertyMap`, `useDeviceEventsStream`, wildcard WebSocket subscriptions, or recursive OWPROV/OWGW queries to assemble Dashboard totals.
2. **Existing Structural Tree Reuse:** The Dashboard scope selector MUST consume the **Existing** `GET /api/v1/properties/tree` contract (`usePropertyTree`) so scope options load independently and contain zero Device serial arrays.
3. **No Unscoped OWGW Dashboard Endpoint:** MDU and the UI MUST NOT consume OWGW's `GET /api/v1/deviceDashboard`, because that endpoint aggregates the entire OWGW database globally without OWPROV scope authorization.
4. **Polling Strategy for Phase 1:** The Dashboard summary MUST use foreground polling (`15_000 ms` via `propertyPollingInterval`, disabled in background tabs) rather than a fleet-wide raw telemetry WebSocket. Coalesced server-side invalidation notifications over WebSocket remain a **Deferred** optimization.
5. **No Invented Classifications:** The UI and MDU MUST NOT invent health labels ("Healthy", "Degraded", "Critical"), resource-pressure thresholds (CPU/memory/temperature), or certificate warning windows (e.g., 30/90 days).

---

## 3. Required UI Components and Behavior

The Dashboard workspace (`DashboardPage`) MUST compose the following components under `src/pages/Dashboard/`:

| Component | Purpose | Data Source | Interactive Actions |
|---|---|---|---|
| `DashboardPage` (container) | Scope selector, debounced attention search/filter, polling, error/denial boundaries, pagination state & navigation | `usePropertyTree`, `useDashboardSummary`, `fetchDashboardCertificates`, `fetchDashboardBusiestLocations` | Scope change, manual refresh, pagination state management, route navigation |
| `DashboardMetrics` | 5-card KPI strip (`Total Devices`, `Online`, `Offline`, `Unknown`, `Affected Locations`) | `summary` | Click `Total Devices` (`issue=all`), `Offline` (`issue=offline`), `Unknown` (`issue=unknown`) |
| `DeviceConnectivity` | Stacked bar & rows for `Online`, `Offline`, `Unknown` | `summary` | Pre-set `DevicesUiStore` status filter (`online` / `offline`) and navigate to `/devices` |
| `MonitoringCoverage` | `Status measured`, `Sanity measured`, `Sanity unavailable`, snapshot freshness timestamp | `summary`, `dataQuality.asOf` / `generatedAt` | Read-only observational coverage |
| `ClientBands` | Total connected clients, proportional bar, and `2.4 GHz` / `5 GHz` / `6 GHz` breakdown + contributing online Devices | `clients` | Read-only live band breakdown |
| Attention filter bar + `AttentionLocations` | Debounced search (300 ms), issue selector (`all` / `offline` / `unknown`), server-paginated table of affected locations | `attention` | Page left/right (`pageIndex`), **Investigate** -> `/properties/:scopeType/:scopeId/devices?availability=<primaryReason>` |
| `CertificateExpiry` | `Known` / `Expired` / `Unavailable` counters, bounded expired (5) + upcoming (10) rows, incremental **Load more** | `certificates` + `dashboard/certificates` | **Open Device** -> `/devices?serial=<serialNumber>`, **Load more expired**, **Load more upcoming** |
| `BusiestLocations` | Ranked direct authorized locations with `totalClients > 0`, `Online APs`, `Total Clients`, `2.4G / 5G / 6G` bar & counts, incremental **Load more** | `busiestLocations` + `dashboard/busiest-locations` | **Open Location** -> `/properties/:scopeType/:scopeId/devices`, **Load more locations** |

### 3.1 Component Rules and Presentation Constraints

1. **Navigation Ownership:** Subcomponents (`AttentionLocations`, `CertificateExpiry`, `BusiestLocations`, `DeviceConnectivity`) MUST remain presentation-focused and delegate routing (`navigate(...)`) back to `DashboardPage` via callbacks.
2. **Scope Selector & Revocation Detection:**
   - Scope values MUST encode `${type}:${id}` (or `'all'` for `"All authorized locations"`).
   - `selectedStillAuthorized` MUST be evaluated as true while `treeLoading` or `treeError` is true so an independent structural tree failure does not block an authorized summary query, and MUST become false only when a successful tree response omits the previously selected scope.
   - When `selectedStillAuthorized` becomes false, the UI MUST stop fetching `dashboard/summary`, clear extra paginated rows, and show an inline warning banner asking the operator to select another authorized location.
3. **Attention Filtering Isolation:** Changing `search` or `issue` MUST affect only `attention` pagination (`pageIndex` resets to `0`) and MUST NOT alter `summary`, `clients`, `certificates`, or `busiestLocations`.
4. **Incremental "Load More" Pagination (`CertificateExpiry` and `BusiestLocations`):**
   - Summary responses supply the initial bounded lists (up to 5 expired certificates, up to 10 upcoming certificates, and up to 10 busiest locations) plus authoritative scope totals (`expiredDevices`, `knownExpiryDevices - expiredDevices`, `busiestLocations.totalCount`).
   - Clicking **Load more expired**, **Load more upcoming**, or **Load more locations** MUST fetch the next slice starting at `offset = currentMergedItems.length` with `limit = 20`.
   - Merged items MUST be deduplicated by unique key (`serialNumber` for certificates; `${scopeType}:${scopeId}` for busiest locations).
   - Pagination state MUST track the active `${principalKey}:${scopeKey}` and a monotonic request epoch reference so out-of-order responses from prior scopes or refreshes are discarded.
   - Extra loaded items MUST reset on scope change, principal change, manual refresh, or authorization denial.
   - If a **Load more** request returns `nextOffset === undefined`, that bucket MUST be marked exhausted so the button does not re-trigger empty fetches.
   - If a **Load more** request returns `401`, `403`, or `404`, the UI MUST clear extra paginated rows and trigger an immediate summary refetch so fail-closed access denial hides protected data.
5. **Certificate Expiry Labeling:**
   - Rows MUST display factual relative days (`Expired N day(s) ago` or `Expires in N day(s)`) and exact localized timestamp (`new Date(expiresAt).toLocaleString()`).
   - The UI MUST NOT render 30-day or 90-day warning badges/thresholds.
6. **Table Semantics:** All table components MUST use proper semantic table elements (`table`, `thead`, `tbody`, `tr`, `th`, `td`) with responsive horizontal scroll (`overflowX="auto"`).

---

## 4. API Contracts (Existing and Proposed)

### 4.1 Summary of Endpoints

| Endpoint | Service | Status | Purpose |
|---|---|---|---|
| `GET /api/v1/properties/tree` | `mango-mdu-service` | **Existing** | Load authorized structural Property/Venue options without Device serials |
| `GET /api/v1/dashboard/summary` | `mango-mdu-service` | **Proposed** | Authorized Dashboard KPIs, connectivity, coverage, clients, bounded certificates, bounded busiest locations, and paginated attention locations |
| `GET /api/v1/dashboard/certificates` | `mango-mdu-service` | **Proposed** | Offset-paginated authorized Device certificate expirations (`expired` or `upcoming`) |
| `GET /api/v1/dashboard/busiest-locations` | `mango-mdu-service` | **Proposed** | Offset-paginated authorized locations ranked by live connected Wi-Fi clients |

---

### 4.2 Proposed Endpoint: `GET /api/v1/dashboard/summary`

**Status:** Proposed (to be implemented in `mango-mdu-service` backend PR).

#### Query Parameters

| Parameter | Type | Default | Validation | Description |
|---|---|---|---|---|
| `scopeType` | string enum | `all` | `all \| property \| venue` | `all` aggregates all scopes authorized for the caller |
| `scopeId` | string | — | Required for `property` or `venue`; forbidden (`400`) when `scopeType=all` | Authorized Property or Venue UUID |
| `issue` | string enum | `all` | `all \| offline \| unknown` | Filters `attention.items` only |
| `search` | string | `""` | Max 128 runes | Case-insensitive substring filter on `attention.items` name & `visiblePath` |
| `pageIndex` | integer | `0` | `0..1000000` | Zero-based page index for `attention.items` |
| `pageSize` | integer | `10` | `1..50` | Page size for `attention.items` |

#### Response Schema (`200 OK`)

```json
{
  "scope": {
    "type": "all",
    "id": "optional-scope-id",
    "name": "All authorized locations"
  },
  "summary": {
    "totalDevices": 120,
    "onlineDevices": 112,
    "offlineDevices": 6,
    "unknownDevices": 2,
    "statusMeasuredFor": 118,
    "sanityMeasuredDevices": 109,
    "sanityUnavailableDevices": 3,
    "affectedLocations": 3,
    "onlinePercent": 93.3,
    "statusCoveragePercent": 98.3
  },
  "clients": {
    "totalClients": 412,
    "clients2G": 98,
    "clients5G": 264,
    "clients6G": 50,
    "devicesWithData": 112
  },
  "busiestLocations": {
    "totalCount": 14,
    "items": [
      {
        "scopeType": "venue",
        "scopeId": "venue-1",
        "name": "Lobby & Lounge",
        "visiblePath": ["Sunrise Apartments", "Lobby & Lounge"],
        "totalDevices": 8,
        "onlineDevices": 8,
        "devicesWithData": 8,
        "totalClients": 94,
        "clients2G": 22,
        "clients5G": 60,
        "clients6G": 12
      }
    ]
  },
  "firmware": {
    "items": [{ "name": "v3.2.0", "count": 110 }],
    "otherCount": 2,
    "unknownCount": 8,
    "distinctCount": 3
  },
  "models": {
    "items": [{ "name": "EA8300", "count": 90 }],
    "otherCount": 0,
    "unknownCount": 30,
    "distinctCount": 1
  },
  "certificates": {
    "knownExpiryDevices": 115,
    "unknownExpiryDevices": 5,
    "expiredDevices": 2,
    "expired": [
      {
        "serialNumber": "60cf84f22290",
        "name": "AP-Lobby-01",
        "scopeType": "venue",
        "scopeId": "venue-1",
        "locationName": "Lobby & Lounge",
        "expiresAt": "2026-11-30T10:00:00Z"
      }
    ],
    "nextExpirations": [
      {
        "serialNumber": "dc62796520cd",
        "name": "AP-Floor2-04",
        "scopeType": "venue",
        "scopeId": "venue-2",
        "locationName": "Floor 2",
        "expiresAt": "2029-02-28T12:42:22Z"
      }
    ]
  },
  "attention": {
    "items": [
      {
        "scopeType": "venue",
        "scopeId": "venue-3",
        "name": "Basement Garage",
        "visiblePath": ["Sunrise Apartments", "Basement Garage"],
        "totalDevices": 4,
        "onlineDevices": 2,
        "offlineDevices": 2,
        "unknownDevices": 0,
        "affectedDevices": 2,
        "primaryReason": "offline"
      }
    ],
    "pageIndex": 0,
    "pageSize": 10,
    "totalCount": 3,
    "totalPages": 1
  },
  "dataQuality": {
    "state": "complete",
    "partial": false,
    "inventoryAuthoritative": true,
    "unknownDeviceCount": 2,
    "asOf": "2026-12-07T09:15:00Z",
    "authorizationAsOf": "2026-12-07T09:14:55Z",
    "generatedAt": "2026-12-07T09:15:01Z",
    "errors": []
  }
}
```

> [!NOTE]
> **Optional Future Distribution Fields (`firmware`, `models`):** The proposed `dashboard/summary` contract MAY include `firmware` and `models` distribution summaries (top 6 + `otherCount`, `unknownCount`, `distinctCount`). The UI types these fields as optional and may add dedicated distribution cards in a future iteration without requiring a backend schema change.

#### Sorting & Bounding Guarantees

- `attention.items`: Locations with `offlineDevices + unknownDevices > 0`, sorted by `primaryReason` priority (`offline` before `unknown`), then `affectedDevices` desc, then affected ratio desc, then `scopeType:scopeId` asc.
- `certificates.expired`: Up to **5** items (`expiresAt <= now`), sorted most recently expired first (`expiresAt` desc, tie-broken by normalized `serialNumber` asc).
- `certificates.nextExpirations`: Up to **10** items (`expiresAt > now`), sorted soonest expiring first (`expiresAt` asc, tie-broken by normalized `serialNumber` asc).
- `busiestLocations.items`: Up to **10** items (direct authorized locations with `totalClients > 0` across online Devices), sorted by `totalClients` desc, `devicesWithData` desc, `totalDevices` desc, and `scopeType:scopeId` asc.

---

### 4.3 Proposed Endpoint: `GET /api/v1/dashboard/certificates`

**Status:** Proposed (to be implemented in `mango-mdu-service` backend PR).

#### Query Parameters

| Parameter | Type | Default | Validation | Description |
|---|---|---|---|---|
| `scopeType` | string enum | `all` | `all \| property \| venue` | Target authorized scope |
| `scopeId` | string | — | Required for `property` or `venue`; forbidden for `all` | Authorized Property or Venue UUID |
| `status` | string enum | `expired` | `expired \| upcoming` | Selects expired (`<= now`) or upcoming (`> now`) certificate slice |
| `offset` | integer | `0` | `0..1000000` | Zero-based item offset |
| `limit` | integer | `20` | `1..50` | Maximum items returned |

#### Response Schema (`200 OK`)

```json
{
  "scope": { "type": "all", "name": "All authorized locations" },
  "status": "expired",
  "items": [
    {
      "serialNumber": "60cf84f22290",
      "name": "AP-Lobby-01",
      "scopeType": "venue",
      "scopeId": "venue-1",
      "locationName": "Lobby & Lounge",
      "expiresAt": "2026-11-30T10:00:00Z"
    }
  ],
  "offset": 5,
  "limit": 20,
  "totalCount": 27,
  "nextOffset": 25,
  "dataQuality": {
    "state": "complete",
    "partial": false,
    "inventoryAuthoritative": true,
    "unknownDeviceCount": 0,
    "asOf": "2026-12-07T09:15:00Z",
    "authorizationAsOf": "2026-12-07T09:14:55Z",
    "generatedAt": "2026-12-07T09:15:01Z",
    "errors": []
  }
}
```

`nextOffset` MUST be omitted when `offset + items.length >= totalCount`.

---

### 4.4 Proposed Endpoint: `GET /api/v1/dashboard/busiest-locations`

**Status:** Proposed (to be implemented in `mango-mdu-service` backend PR).

#### Query Parameters

| Parameter | Type | Default | Validation | Description |
|---|---|---|---|---|
| `scopeType` | string enum | `all` | `all \| property \| venue` | Target authorized scope |
| `scopeId` | string | — | Required for `property` or `venue`; forbidden for `all` | Authorized Property or Venue UUID |
| `offset` | integer | `0` | `0..1000000` | Zero-based item offset |
| `limit` | integer | `20` | `1..50` | Maximum items returned |

#### Response Schema (`200 OK`)

```json
{
  "scope": { "type": "all", "name": "All authorized locations" },
  "items": [
    {
      "scopeType": "venue",
      "scopeId": "venue-11",
      "name": "Conference Wing",
      "visiblePath": ["Sunrise Apartments", "Conference Wing"],
      "totalDevices": 6,
      "onlineDevices": 6,
      "devicesWithData": 6,
      "totalClients": 48,
      "clients2G": 10,
      "clients5G": 30,
      "clients6G": 8
    }
  ],
  "offset": 10,
  "limit": 20,
  "totalCount": 14,
  "dataQuality": {
    "state": "complete",
    "partial": false,
    "inventoryAuthoritative": true,
    "unknownDeviceCount": 0,
    "asOf": "2026-12-07T09:15:00Z",
    "authorizationAsOf": "2026-12-07T09:14:55Z",
    "generatedAt": "2026-12-07T09:15:01Z",
    "errors": []
  }
}
```

`nextOffset` MUST be omitted when `offset + items.length >= totalCount`.

---

## 5. Required Backend Authorization, Cache & Error Semantics

All three proposed MDU Dashboard endpoints MUST uphold the following security and reliability invariants when implemented in `mango-mdu-service`:

1. **Strict Fresh Authorization Projection:** Expired OWPROV authorization projections MUST block on an authoritative OWPROV refresh and MUST NOT be served via stale-while-revalidate.
2. **Fail-Closed Denial Invalidation:** Any explicit OWPROV `401` or `403` MUST invalidate the principal's cached projection immediately and return the denial to the UI.
3. **Unauthorized Scope Rejection Before OWGW Lookup:** If `scopeType` is `property` or `venue` and the target `scopeId` is absent from the caller's authorized hierarchy, MDU MUST return `404 Not Found` before calling OWGW.
4. **Authorized Inventory Intersection:** MDU MUST intersect OWGW status records with the caller's authorized OWPROV serial set so any downstream over-response is discarded and never leaks into counts, locations, certificates, or busiest-location rows.
5. **Stale OWGW Field Expiry:** Because certificate expiry is refreshed via OWGW REST reconciliation (60s fresh cache, 120s max stale age) and not maintained by Kafka patches, MDU MUST omit expired certificate expiry values after `120s` so stale records report as `Unavailable`.
6. **Offline Client Exclusion:** Offline Devices MUST NOT contribute cached `associations_2G/5G/6G` counts to `clients` or `busiestLocations`.
7. **HTTP Error Codes:** All three endpoints MUST return standard MDU error envelopes for `400`, `401`, `403`, `404`, `500`, `502`, and `503`.

---

## 6. Frontend Data Structures & Query State Contract

### 6.1 TypeScript Interfaces (`src/api/dashboard.ts`)

```ts
export type DashboardIssue = 'all' | 'offline' | 'unknown';
export type DashboardScopeType = 'all' | PropertyScopeType;
export type DashboardCertificateStatus = 'expired' | 'upcoming';

export interface DashboardSummaryMetrics {
  totalDevices: number;
  onlineDevices: number;
  offlineDevices: number;
  unknownDevices: number;
  statusMeasuredFor: number;
  sanityMeasuredDevices: number;
  sanityUnavailableDevices: number;
  affectedLocations: number;
  onlinePercent: number | null;
  statusCoveragePercent: number | null;
}

export interface DashboardClients {
  totalClients: number;
  clients2G: number;
  clients5G: number;
  clients6G: number;
  devicesWithData: number;
}

export interface DashboardBusiestLocationItem {
  scopeType: PropertyScopeType;
  scopeId: string;
  name: string;
  visiblePath: string[];
  totalDevices: number;
  onlineDevices: number;
  devicesWithData: number;
  totalClients: number;
  clients2G: number;
  clients5G: number;
  clients6G: number;
}

export interface DashboardBusiestLocations {
  totalCount: number;
  items: DashboardBusiestLocationItem[];
}

export interface DashboardCertificateItem {
  serialNumber: string;
  name: string;
  scopeType: PropertyScopeType;
  scopeId: string;
  locationName: string;
  expiresAt: string;
}

export interface DashboardCertificates {
  knownExpiryDevices: number;
  unknownExpiryDevices: number;
  expiredDevices: number;
  expired: DashboardCertificateItem[];
  nextExpirations: DashboardCertificateItem[];
}

export interface DashboardAttentionItem {
  scopeType: PropertyScopeType;
  scopeId: string;
  name: string;
  visiblePath: string[];
  totalDevices: number;
  onlineDevices: number;
  offlineDevices: number;
  unknownDevices: number;
  affectedDevices: number;
  primaryReason: Exclude<DashboardIssue, 'all'>;
}
```

### 6.2 Query Keys & Cache Isolation

- React Query key MUST be `['dashboard-summary', principalKey, filters]` with `enabled: enabled && Boolean(principalKey)`, `staleTime: 10_000`, `refetchInterval: (query) => propertyPollingInterval(query, 15_000)`, `refetchIntervalInBackground: false`, and `retry: 1`.
- Changing `principalKey` (user switch/logout/login) MUST isolate summary caches and reset any loaded certificate/busiest-location pages.

---

## 7. Frontend Test Requirements

Frontend unit and contract tests MUST verify:

1. Dashboard consumes `dashboard/summary` with principal-scoped query keys and 15-second `propertyPollingInterval`.
2. Scope options originate from `usePropertyTree()`, removed scopes halt requests without silent fallback, and `401`/`403`/`404` denials hide previously retained Dashboard data.
3. Dashboard does not invoke `usePropertyMap`, `usePropertyPortfolio`, `useDeviceEventsStream`, or `ALL_DEVICES_WILDCARD`, and does not render unsupported history/trend or resource-pressure views.
4. Connectivity presents only mutually exclusive `Online`, `Offline`, and `Unknown` states without a fourth "Degraded" connectivity state.
5. `ClientBands` renders factual `2.4 GHz`, `5 GHz`, and `6 GHz` totals, and `DeviceConnectivity` quick actions set the status filter before navigating to `/devices`.
6. `CertificateExpiry` displays exact OWGW `expiresAt` values without 30/90-day thresholds, supports **Load more expired** / **Load more upcoming** via `dashboard/certificates`, and delegates `Open Device` navigation to `DashboardPage`.
7. `BusiestLocations` groups live clients by authorized location, supports **Load more locations** via `dashboard/busiest-locations`, and delegates `Open Location` navigation to `DashboardPage`.

---

## 8. Delivery Status & Definition of Done

The Dashboard UI and APIs specified in this document are **planned Phase 1 deliverables** pending specification acceptance. Implementation will proceed via:

1. Backend PR in `mango-mdu-service` introducing `GET /api/v1/dashboard/summary`, `GET /api/v1/dashboard/certificates`, and `GET /api/v1/dashboard/busiest-locations` plus OpenAPI docs and authorization/pagination tests.
2. Frontend PR in `mango-operator-ui` implementing `src/api/dashboard.ts`, `DashboardPage`, its subcomponents, and contract tests.

Implementation is complete only when:

1. All UI components in Section 3 match the behavioral and visual contracts without fabricated thresholds or unsupported history.
2. All backend security, authorization-intersection, and stale-field rules in Section 5 pass service/handler tests.
3. All frontend contract checks in Section 7, TypeScript compilation, production Vite build, and targeted ESLint checks pass.
