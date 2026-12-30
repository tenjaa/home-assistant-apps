# tiny-TRMNL

A tiny [TRMNL](https://trmnl.com/) webserver for Home Assistant.
No database (maybe a tiny database like SQLite in the future), no complexity (maybe a little bit of complexity in the future).

To edit your screens, use the add-on's **Web UI** or visit `http://<home-assistant-host>:8080/`.

## Connect a TRMNL device

The stock TRMNL firmware can use tiny-TRMNL as its custom server (BYOS):

1. Hold the device's setup button, connect to its setup Wi-Fi, and configure Wi-Fi and the **Custom server** URL to the address of the app, for example `http://192.168.1.10:8080`.
2. Open the tiny-TRMNL Web UI, select **Devices**, and assign a saved screen with the same dimensions as the device (OG: 800×480; X: 1872×1404). Set the device refresh interval and save.

Devices enroll automatically, including devices that already have a credential, and their credentials and settings are stored in `/data/devices.json`. An unassigned device waits until a matching screen is assigned. Screen refresh controls content generation; device refresh controls how often the device wakes and requests an image. Changes arrive on the next wake. Removing a device invalidates its credential; reset its setup to enroll it again.

When `baseUrl` is set to localhost, the app uses the server address the device requested for image downloads. Set `baseUrl` explicitly to the device-reachable URL when using a reverse proxy or a different public address. The Devices section also shows the last 100 logs received from each device; these are stored locally and may contain sensitive details.

Automatic enrollment and the management UI are intended for a **trusted network**. Anyone who can reach the setup endpoint can enroll a device or retrieve an existing device's credential using its MAC address. Plain HTTP does not protect credentials or screen contents in transit. Do not expose the app directly to the internet. This first version does not manage firmware updates or playlists.

**Disclaimer:** This project is not affiliated with, endorsed by, or associated with [TRMNL](https://trmnl.com/). It is an independent implementation.
