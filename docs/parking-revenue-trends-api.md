# Parking revenue trends

`GET /api/v1/parking-overview/revenue-trends`

Chart data for Dashboard → Parking overview → Revenue trends. A success body is `{ statusCode, message: "Success", data }`. Dates are `YYYY-MM-DD` on the Manila calendar. Money is a two-decimal peso string. Weeks start on Monday.

## Auth

`parking:view`, the same permission as `GET /parking-overview/summary`. Owner, admin, and member have it. A custom role needs `parking:view`. `reports:view_parking` does not open this route. Parking attendants and residents cannot call it.

A caller limited to some properties sees only those. `propertyId` outside that list is 403.

## Query

| Param | Type | Notes |
| --- | --- | --- |
| `granularity` | `daily` \| `weekly` \| `monthly` | Optional. Default `daily`. |
| `from` | `YYYY-MM-DD` | Optional. First day, inclusive. Default is the start of the lookback below. |
| `to` | `YYYY-MM-DD` | Optional. Last day, inclusive. Default is Manila today. |
| `propertyId` | uuid | Optional. |
| `terminalId` | uuid | Optional. Exits at that terminal, and pass payments taken on that terminal's shifts. Office and bill pass payments have no shift, so they drop out. |

With `from` omitted, the window is the current bucket plus the previous ones, ending on `to`: 30 days, 12 weeks, or 12 months. `from` after `to` is 400. The chart allows at most 366 days, 104 weeks, or 36 months.

## Response `data`

| Field | Type |
| --- | --- |
| `granularity` | `daily` \| `weekly` \| `monthly` |
| `from` | string, `YYYY-MM-DD` |
| `to` | string, `YYYY-MM-DD` |
| `points` | array, one entry per bucket in the window, including empty ones |
| `points[].bucket` | string. A day or the Monday a week starts on (`YYYY-MM-DD`), or a month (`YYYY-MM`) |
| `points[].startsOn` | string, `YYYY-MM-DD`. First day of the bucket inside the window |
| `points[].endsOn` | string, `YYYY-MM-DD`. Last day of the bucket inside the window |
| `points[].sessionRevenue` | string. Sum of `feeAmount` on `PAID` sessions whose exit falls in the bucket |
| `points[].passRevenue` | string. Pass payments recorded in the bucket, minus refunds recorded in the bucket |
| `points[].revenue` | string. `sessionRevenue` plus `passRevenue` |
| `total` | string. Sum of `points[].revenue` |

Open and voided sessions are left out. An unpaid pass bill is not a sale. A pass-covered exit adds its gate fee only (often `0.00`); the sale counts on the day the pass payment was recorded. A refund reduces `passRevenue` on the day it was recorded.

```json
{
  "statusCode": 200,
  "message": "Success",
  "data": {
    "granularity": "daily",
    "from": "2026-12-01",
    "to": "2026-12-03",
    "points": [
      {
        "bucket": "2026-12-01",
        "startsOn": "2026-12-01",
        "endsOn": "2026-12-01",
        "sessionRevenue": "0.00",
        "passRevenue": "0.00",
        "revenue": "0.00"
      },
      {
        "bucket": "2026-12-02",
        "startsOn": "2026-12-02",
        "endsOn": "2026-12-02",
        "sessionRevenue": "120.50",
        "passRevenue": "1500.00",
        "revenue": "1620.50"
      },
      {
        "bucket": "2026-12-03",
        "startsOn": "2026-12-03",
        "endsOn": "2026-12-03",
        "sessionRevenue": "80.00",
        "passRevenue": "-200.00",
        "revenue": "-120.00"
      }
    ],
    "total": "1500.50"
  }
}
```
