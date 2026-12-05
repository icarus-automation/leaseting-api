# Parking peak hours

`GET /api/v1/parking-overview/peak-hours`

Chart data for Dashboard → Parking overview → Peak hours: how many stays arrived and left in each hour of the day. A success body is `{ statusCode, message: "Success", data }`. Dates are `YYYY-MM-DD` on the Manila calendar, and hours are Manila clock hours, the same fixed offset revenue trends uses.

## Auth

`parking:view`, the same as the other Parking overview reads. Owner, admin, and member have it. A custom role needs `parking:view`. Parking attendants and residents cannot call it.

A caller limited to some properties sees only stays at those properties' terminals. `propertyId` outside that list is 403.

## Query

The same query as [revenue trends](parking-revenue-trends-api.md), so sending the query the Revenue trends card sent gives the same window.

| Param | Type | Notes |
| --- | --- | --- |
| `granularity` | `daily` \| `weekly` \| `monthly` | Optional. Default `daily`. Picks only the default lookback and the longest range; hours are never split by it. |
| `from` | `YYYY-MM-DD` | Optional. First day, inclusive. |
| `to` | `YYYY-MM-DD` | Optional. Last day, inclusive. Default is Manila today. |
| `propertyId` | uuid | Optional. Stays at that property's terminals. |
| `terminalId` | uuid | Optional. Stays at that terminal. |

With `from` omitted the window is 30 days, 12 weeks (from a Monday), or 12 months (from the 1st), ending on `to`. `from` after `to` is 400, and so is a range longer than 366 days, 104 weeks, or 36 months.

## Response `data`

| Field | Type |
| --- | --- |
| `from` | string, `YYYY-MM-DD` |
| `to` | string, `YYYY-MM-DD` |
| `arrivals` | number. Sum of `hours[].arrivals` |
| `exits` | number. Sum of `hours[].exits` |
| `hours` | array of 24, hour `0` (midnight to 1 AM) through `23`, quiet hours included |
| `hours[].hour` | number, 0 to 23 |
| `hours[].arrivals` | number. Stays whose `entryAt` falls in the window and in this hour |
| `hours[].exits` | number. Stays whose `exitAt` falls in the window and in this hour |

Voided stays are left out of both. A stay still parked has no exit, so it counts as an arrival only. A pass-covered stay counts like any other. A stay that arrived before the window and left inside it counts as an exit only; one that arrived inside and left after counts as an arrival only.

`arrivals` and `exits` are both `0` when the range had no stays; `hours` still has 24 entries.

```json
{
  "statusCode": 200,
  "message": "Success",
  "data": {
    "from": "2026-11-06",
    "to": "2026-12-05",
    "arrivals": 412,
    "exits": 398,
    "hours": [
      { "hour": 0, "arrivals": 2, "exits": 5 },
      { "hour": 1, "arrivals": 0, "exits": 1 },
      { "hour": 8, "arrivals": 61, "exits": 4 }
    ]
  }
}
```

The example shortens `hours`; the API always returns all 24.
