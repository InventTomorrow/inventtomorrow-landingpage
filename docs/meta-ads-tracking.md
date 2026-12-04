# Meta ads tracking

Send paid traffic to `https://inventtomorrow.pro/free-audit-ads`.

## 1. Switch it on (Vercel, Production environment)

| Variable | Where to find it | Notes |
| --- | --- | --- |
| `VITE_META_PIXEL_ID` | Events Manager → Data sources → your pixel → Settings → Dataset ID | Public. Read at build time, so redeploy after changing it. |
| `META_PIXEL_ID` | Same ID | Used by the server. |
| `META_CAPI_ACCESS_TOKEN` | Same Settings page → Conversions API → Generate access token | Secret. Never paste it into chat, code or a `VITE_` variable. |
| `META_CAPI_TEST_EVENT_CODE` | Events Manager → Test events | Testing only. Remove it before running ads. |

With these empty, no Meta script loads and nothing is sent.

## 2. URL parameters for every ad

Paste into the ad's **URL parameters** field:

```
utm_source=facebook&utm_medium=paid_social&utm_campaign={{campaign.name}}&utm_content={{ad.name}}&utm_term={{adset.name}}&utm_id={{campaign.id}}
```

## 3. Events

| Event | When it fires | Use |
| --- | --- | --- |
| `PageView` | Every page | Audiences |
| `Lead` | Audit report delivered to the screen | All audit leads |
| `QualifiedLead` (custom) | Same, when past inquiries are 200+ or "No idea" | Make a custom conversion from it and optimize campaigns for it |
| `Schedule` | Call request sent | The booked call |

The browser and the server send each event with the same event ID, so Meta counts it once.
Server events include a SHA-256 hash of the email, first name and phone, plus IP address,
browser user agent and the Meta click cookies.

## 4. Which ad produced which booked call

1. In the bookings tab, each row has `UTM Source`, `UTM Medium`, `UTM Campaign`, `UTM Content` (the ad name) and `Click ID`.
2. `Audit Submission ID` links that booking to its row in the audits tab, which holds `Qualified`, `Crew Size`, `Software`, `Past Inquiries` and the same campaign columns.
3. The Slack alert shows the same details.

Those columns are filled only after they exist in the sheet: run `npm run setup:sheets` once.
It adds missing headers at the end of each tab and keeps existing data.

## 5. Test before spending money

1. Set `META_CAPI_TEST_EVENT_CODE` and deploy.
2. Open Events Manager → Test events, then visit `/free-audit-ads?utm_source=facebook&utm_campaign=test`.
3. Complete the audit and request a call. Check that `PageView`, `Lead`, `QualifiedLead` and `Schedule` arrive, with browser and server copies marked as deduplicated.
4. Remove the test code, redeploy, and delete the test rows from the sheet.
