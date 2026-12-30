<!-- https://contributors.home-assistant.io/apps/guides/presentation/#changelog -->

## 0.0.18

- Remove weather screens. Invalid plugin configurations remain visible in management and display an error screen.
- Show the configured custom server URL on the Devices screen.
- Improve screen safety by escaping calendar data, validating calendar identifiers, and limiting refresh intervals and screen sizes.

## 0.0.17

- Manage TRMNL OG and X devices locally, assign screens, configure refresh intervals, and view device logs.
- Open the management interface through Home Assistant ingress; the previous direct management URL is no longer available. Existing device and image URLs continue to work.
- Use a Home Assistant-inspired management interface with light and dark appearance options.
- Automatically offer official production firmware updates to supported TRMNL OG and X devices when a configured screen is available, including at night. Unknown or ambiguous versions and unavailable releases are skipped; firmware checks run in the background.
- Optionally use an on/off Home Assistant helper (`ha.nighttimeEntity`) to extend device sleep until at least eight hours after it turns on, without shortening the normal refresh interval. Content continues updating; unavailable helpers leave normal refresh behavior unchanged. Sleeping devices cannot wake early if the helper turns off. Devices without a compatible image keep their normal setup polling.

## 0.0.16

- Update Node.js and ImageMagick

## 0.0.15

- Fix app startup by using Node.js 24

## 0.0.14

- Keep calendar data across restarts and show cached events when a calendar update fails
- Show each calendar's last update time and a clearer failure warning
- Use supported calendar screens for new configurations
- Update application dependencies

## 0.0.13

- Handle calendar fetch failures gracefully instead of crashing

## 0.0.12

- WebUI to configure screen sizes and layouts

## 0.0.11

- Fix missing Firefox after Playwright updates by matching all Playwright versions
- Verify Firefox launches during image builds

## 0.0.10

- Use four calendar columns instead of five on screens at least 1600 pixels wide

## 0.0.9

- Fix large screen calendar layout

## 0.0.8

- Fill multiple calendar columns for wider screens

## 0.0.7

- Allow configuring custom screen sizes

## 0.0.6

- Add `POST /api/config/screens` to validate, persist, and hot-reload screen configs

## 0.0.5

- Move screen definitions out of Home Assistant add-on options into `/data/screens.json`
- Create a demo `/data/screens.json` automatically on first run when none exists

## 0.0.4

- Fix add-on option validation by switching to the new `baseUrl`/`ha`/`screenConfigs` config structure
- Remove stale required `quotes` option from Home Assistant schema

## 0.0.3

- Don't crash if gathering data fails, just show an error message on the screen

## 0.0.2

- Support multiple different screens

## 0.0.1

- Initial release
