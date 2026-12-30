const $ = (id) => document.getElementById(id);
const themeKey = 'tiny-trmnl-theme';
const themeControl = $('theme');

function applyTheme(value) {
  const theme = ['light', 'dark'].includes(value) ? value : 'auto';
  document.documentElement.dataset.theme = theme;
  themeControl.value = theme;
}

try {
  applyTheme(localStorage.getItem(themeKey));
} catch {
  applyTheme('auto');
}
themeControl.addEventListener('change', () => {
  applyTheme(themeControl.value);
  try {
    localStorage.setItem(themeKey, themeControl.value);
  } catch {
    // Appearance still works for this page when storage is unavailable.
  }
});

const form = $('form');
let screens = [];
let invalidScreens = new Map();
let savedIds = new Set();
let selected = -1;
let calendars = [];
let dirty = false;
let busy = false;
let previewVersion = 0;
let devices = [];
let deviceLoadVersion = 0;
let currentSection = 'screens';

function invalidScreen(screen) {
  return screen && invalidScreens.get(screen.screenId);
}

function receiveScreens(result) {
  screens = result.screenConfigs;
  invalidScreens = new Map(Object.entries(result.invalidScreens || {}));
  for (const [screenId] of invalidScreens) {
    if (!screens.some((screen) => screen.screenId === screenId))
      screens.push({ screenId });
  }
  for (const screen of screens) {
    if (
      !invalidScreen(screen) &&
      (screen.pluginId !== 'calendar' ||
        !Array.isArray(screen.pluginConfig?.calendars) ||
        screen.pluginConfig.calendars.some(
          (calendar) =>
            !calendar ||
            typeof calendar.entity !== 'string' ||
            typeof calendar.label !== 'string',
        ) ||
        !screen.screenSize)
    ) {
      invalidScreens.set(screen.screenId, {
        message: 'This screen has unsupported or invalid configuration fields.',
        config: structuredClone(screen),
      });
    }
  }
  savedIds = new Set(screens.map((screen) => screen.screenId));
}

function showSection(section) {
  currentSection = section;
  $('workspace').hidden = section !== 'screens';
  $('status').hidden = section !== 'screens';
  $('save').hidden = section !== 'screens';
  $('devices-panel').hidden = section !== 'devices';
  for (const name of ['screens', 'devices']) {
    const button = $(`show-${name}`);
    button.setAttribute('aria-pressed', String(name === section));
    button.classList.toggle('secondary', name !== section);
  }
  if (section === 'devices') loadDevices();
  else resizePreview();
}
$('show-screens').addEventListener('click', () => showSection('screens'));
$('show-devices').addEventListener('click', () => showSection('devices'));

function message(element, text, error = false) {
  element.textContent = text;
  element.classList.toggle('error', error);
}

async function request(path, body) {
  const response = await fetch(
    path,
    body === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
  );
  if (!response.ok) {
    const result = await response.json();
    throw new Error(result.error || `Request failed (${response.status})`);
  }
  return response;
}

function changed() {
  dirty = true;
  $('save').disabled = busy;
  message($('status'), 'Unsaved changes');
  invalidatePreview();
}

function invalidatePreview() {
  previewVersion++;
  $('preview').hidden = true;
  $('preview-size').style.height = '0';
  message($('preview-status'), 'Select Update preview to render this screen.');
  $('endpoints').hidden = true;
}

function renderList() {
  $('screens').replaceChildren();
  $('empty').hidden = screens.length > 0;
  screens.forEach((screen, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.disabled = busy;
    button.setAttribute('aria-current', String(index === selected));
    button.textContent = screen.screenId || 'Untitled screen';
    const detail = document.createElement('small');
    const invalid = invalidScreen(screen);
    button.classList.toggle('invalid-screen', !!invalid);
    detail.textContent = invalid
      ? 'Invalid screen'
      : `${screen.pluginId} / ${screen.screenSize.width} x ${screen.screenSize.height}`;
    button.append(detail);
    button.addEventListener('click', () => selectScreen(index));
    $('screens').append(button);
  });
}

function selectScreen(index) {
  selected = index;
  invalidatePreview();
  const screen = screens[index];
  const invalid = invalidScreen(screen);
  $('editor').hidden = !screen;
  $('preview-panel').hidden = !screen || !!invalid;
  form.hidden = !screen || !!invalid;
  $('fields').disabled = busy || !!invalid;
  $('invalid-screen').hidden = !invalid;
  $('invalid-message').textContent = invalid?.message || '';
  $('invalid-config').textContent = invalid
    ? JSON.stringify(invalid.config, null, 2)
    : '';
  renderList();
  if (!screen || invalid) return;
  for (const name of ['screenId', 'pluginId', 'refresh']) {
    form.elements.namedItem(name).value = screen[name];
  }
  for (const name of ['width', 'height']) {
    form.elements.namedItem(name).value = screen.screenSize[name];
  }
  renderCalendars();
}

function renderCalendars() {
  $('calendars').replaceChildren();
  const screen = screens[selected];
  if (screen?.pluginId !== 'calendar' || invalidScreen(screen)) return;
  screen.pluginConfig.calendars.forEach((calendar, index) => {
    const row = document.createElement('div');
    row.className = 'calendar-row';
    const label = document.createElement('label');
    label.textContent = 'Calendar';
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Calendar');
    select.add(new Option('Choose a calendar', ''));
    for (const available of calendars) {
      select.add(
        new Option(
          `${available.name} (${available.entity_id})`,
          available.entity_id,
        ),
      );
    }
    if (
      calendar.entity &&
      !calendars.some((item) => item.entity_id === calendar.entity)
    ) {
      select.add(
        new Option(`${calendar.entity} (configured)`, calendar.entity),
      );
    }
    select.add(new Option('Enter entity ID manually...', '__manual'));
    select.value = calendar.entity;
    select.required = true;
    label.append(select);
    const manualLabel = document.createElement('label');
    manualLabel.textContent = 'Calendar entity ID';
    manualLabel.hidden = true;
    const manual = document.createElement('input');
    manual.placeholder = 'calendar.family';
    manual.disabled = true;
    manualLabel.append(manual);
    select.addEventListener('change', () => {
      const isManual = select.value === '__manual';
      manualLabel.hidden = !isManual;
      manual.disabled = !isManual;
      manual.required = isManual;
      calendar.entity = isManual ? manual.value : select.value;
      changed();
    });
    manual.addEventListener('input', () => {
      calendar.entity = manual.value;
      changed();
    });
    const markerLabel = document.createElement('label');
    markerLabel.textContent = 'One-character label';
    const marker = document.createElement('input');
    marker.value = calendar.label;
    marker.minLength = 1;
    marker.maxLength = 1;
    marker.required = true;
    marker.addEventListener('input', () => {
      calendar.label = marker.value;
      changed();
    });
    markerLabel.append(marker);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'danger';
    remove.textContent = 'Remove calendar';
    remove.addEventListener('click', () => {
      screen.pluginConfig.calendars.splice(index, 1);
      changed();
      renderCalendars();
    });
    row.append(label, manualLabel, markerLabel, remove);
    $('calendars').append(row);
  });
}

form.addEventListener('input', (event) => {
  const screen = screens[selected];
  const input = event.target;
  if (!screen || invalidScreen(screen) || !input.name) return;
  const value = input.type === 'number' ? input.valueAsNumber : input.value;
  if (['width', 'height'].includes(input.name))
    screen.screenSize[input.name] = value;
  else screen[input.name] = value;
  changed();
  renderList();
});

$('add').addEventListener('click', () => {
  let number = screens.length + 1;
  while (screens.some((screen) => screen.screenId === `screen-${number}`))
    number++;
  screens.push({
    screenId: `screen-${number}`,
    pluginId: 'calendar',
    refresh: 3600,
    screenSize: { width: 800, height: 480 },
    pluginConfig: { calendars: [] },
  });
  changed();
  selectScreen(screens.length - 1);
});
$('delete').addEventListener('click', () => {
  const screen = screens[selected];
  if (!screen || busy) return;
  if (!confirm(`Delete "${screen.screenId}"? This takes effect when you save.`))
    return;
  screens.splice(selected, 1);
  invalidScreens.delete(screen.screenId);
  changed();
  selectScreen(Math.min(selected, screens.length - 1));
});
$('add-calendar').addEventListener('click', () => {
  if (!screens[selected] || invalidScreen(screens[selected])) return;
  screens[selected].pluginConfig.calendars.push({ entity: '', label: 'A' });
  changed();
  renderCalendars();
});

async function loadCalendars() {
  $('reload-calendars').disabled = true;
  message($('calendar-status'), 'Loading calendars...');
  try {
    const response = await request('api/config/calendars');
    calendars = (await response.json()).calendars;
    message(
      $('calendar-status'),
      calendars.length
        ? `${calendars.length} calendars available`
        : 'No calendars found. You can enter an entity ID manually.',
    );
    renderCalendars();
  } catch (error) {
    message(
      $('calendar-status'),
      `${error.message}. You can enter an entity ID manually or retry.`,
      true,
    );
  } finally {
    $('reload-calendars').disabled = false;
  }
}
$('reload-calendars').addEventListener('click', loadCalendars);

function resizePreview() {
  const screen = screens[selected];
  if (!screen || invalidScreen(screen) || $('preview').hidden) return;
  const scale = Math.min(
    1,
    $('preview-container').clientWidth / screen.screenSize.width,
  );
  $('preview').style.width = `${screen.screenSize.width}px`;
  $('preview').style.height = `${screen.screenSize.height}px`;
  $('preview').style.transform = `scale(${scale})`;
  $('preview-size').style.height = `${screen.screenSize.height * scale}px`;
}
new ResizeObserver(resizePreview).observe($('preview-container'));

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!screens[selected] || invalidScreen(screens[selected])) return;
  const version = ++previewVersion;
  const screen = structuredClone(screens[selected]);
  message($('preview-status'), 'Rendering preview...');
  try {
    const response = await request('api/config/preview', screen);
    const html = await response.text();
    if (version !== previewVersion) return;
    $('preview').srcdoc = html;
    $('preview').hidden = false;
    $('resolution').textContent =
      `${screen.screenSize.width} x ${screen.screenSize.height}`;
    message(
      $('preview-status'),
      'Preview of your current settings (not saved).',
    );
    resizePreview();
  } catch (error) {
    if (version === previewVersion)
      message($('preview-status'), error.message, true);
  }
});

function setBusy(value) {
  busy = value;
  $('fields').disabled = value || !!invalidScreen(screens[selected]);
  for (const id of ['add', 'delete', 'save']) $(id).disabled = value;
  renderList();
}

$('save').addEventListener('click', async () => {
  if (
    selected >= 0 &&
    !invalidScreen(screens[selected]) &&
    !form.reportValidity()
  )
    return;
  setBusy(true);
  message(
    $('status'),
    'Saving and generating display images. This may take a moment...',
  );
  try {
    const response = await request('api/config/screens', {
      screenConfigs: screens.map((screen) =>
        invalidScreen(screen) ? invalidScreen(screen).config : screen,
      ),
    });
    receiveScreens(await response.json());
    dirty = false;
    renderDevices();
    selectScreen(Math.min(selected, screens.length - 1));
    message(
      $('status'),
      'All screens saved. Displays will receive the changes on their next request.',
    );
  } catch (error) {
    message($('status'), `Could not save: ${error.message}`, true);
  } finally {
    setBusy(false);
    $('save').disabled = !dirty;
    updateLinks();
  }
});

function updateLinks() {
  const screen = screens[selected];
  $('endpoints').hidden = !screen || dirty || !savedIds.has(screen.screenId);
  if (!screen) return;
  $('image-link').href = `api/image/${encodeURIComponent(screen.screenId)}`;
  $('html-link').href = `api/html/${encodeURIComponent(screen.screenId)}`;
}

function renderDevices() {
  const container = $('devices');
  container.replaceChildren();
  for (const device of devices) {
    const row = document.createElement('form');
    row.className = 'device-row';
    const title = document.createElement('h3');
    title.textContent = `${device.model || 'TRMNL'} — ${device.id}`;
    const details = document.createElement('p');
    details.className = 'hint';
    details.textContent = `${device.width} x ${device.height} · Firmware ${device.firmware || 'unknown'} · Last seen ${device.lastSeen ? new Date(device.lastSeen).toLocaleString() : 'unknown'}${device.battery ? ` · Battery ${device.battery} V` : ''}${device.rssi ? ` · Wi-Fi ${device.rssi} dBm` : ''}`;
    const grid = document.createElement('div');
    grid.className = 'grid';
    const screenLabel = document.createElement('label');
    screenLabel.textContent = 'Assigned screen';
    const select = document.createElement('select');
    select.add(new Option('No screen assigned', ''));
    for (const screen of screens) {
      if (
        savedIds.has(screen.screenId) &&
        screen.screenSize?.width === device.width &&
        screen.screenSize?.height === device.height
      )
        select.add(new Option(screen.screenId, screen.screenId));
    }
    if (
      device.screenId &&
      !Array.from(select.options).some(
        (option) => option.value === device.screenId,
      )
    )
      select.add(
        new Option(
          `${device.screenId} (missing or wrong size)`,
          device.screenId,
        ),
      );
    select.value = device.screenId || '';
    screenLabel.append(select);
    const refreshLabel = document.createElement('label');
    refreshLabel.textContent = 'Device refresh interval (seconds)';
    const refresh = document.createElement('input');
    refresh.type = 'number';
    refresh.min = '60';
    refresh.max = '86400';
    refresh.required = true;
    refresh.value = String(device.refresh);
    refreshLabel.append(refresh);
    grid.append(screenLabel, refreshLabel);
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = 'Save device';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'danger';
    remove.textContent = 'Remove device';
    const actions = document.createElement('div');
    actions.className = 'actions';
    const showLogs = document.createElement('button');
    showLogs.type = 'button';
    showLogs.className = 'secondary';
    showLogs.textContent = 'Show device logs';
    actions.append(save, showLogs, remove);
    const logs = document.createElement('pre');
    logs.className = 'device-logs';
    logs.hidden = true;
    logs.setAttribute('aria-label', 'Device logs');
    row.append(title, details, grid, actions, logs);
    showLogs.addEventListener('click', async () => {
      showLogs.disabled = true;
      try {
        const response = await request(
          `api/config/devices/${encodeURIComponent(device.id)}/logs`,
        );
        const entries = (await response.json()).logs;
        logs.textContent = entries.length
          ? entries
              .map((entry) => {
                const deviceTime =
                  typeof entry.deviceTime === 'number' &&
                  entry.deviceTime > 0 &&
                  entry.deviceTime <= 8640000000000
                    ? new Date(entry.deviceTime * 1000).toISOString()
                    : entry.deviceTime || '';
                return `${entry.receivedAt} [${entry.level}] ${entry.message}${entry.source ? ` (${entry.source})` : ''}${deviceTime ? ` (device time: ${deviceTime})` : ''}`;
              })
              .join('\n')
          : 'No device logs received yet.';
        logs.hidden = false;
        showLogs.textContent = 'Refresh device logs';
      } catch (error) {
        message($('device-status'), error.message, true);
      } finally {
        showLogs.disabled = false;
      }
    });
    row.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (dirty) {
        message(
          $('device-status'),
          'Save screen changes before assigning a device.',
          true,
        );
        return;
      }
      try {
        const response = await request('api/config/devices', {
          id: device.id,
          screenId: select.value || null,
          refresh: refresh.valueAsNumber,
        });
        devices = (await response.json()).devices;
        renderDevices();
        message(
          $('device-status'),
          'Device saved. It will update on its next wake.',
        );
      } catch (error) {
        message($('device-status'), error.message, true);
      }
    });
    remove.addEventListener('click', async () => {
      if (!confirm(`Remove ${device.id}? It can enroll again if it is reset.`))
        return;
      try {
        const response = await request('api/config/remove-device', {
          id: device.id,
        });
        devices = (await response.json()).devices;
        renderDevices();
        message($('device-status'), 'Device removed.');
      } catch (error) {
        message($('device-status'), error.message, true);
      }
    });
    container.append(row);
  }
}

async function loadDevices() {
  const version = ++deviceLoadVersion;
  $('custom-server-url').value = '';
  $('custom-server-url').hidden = true;
  message($('custom-server-url-status'), 'Loading custom server URL...');
  try {
    const response = await request('api/config/devices');
    const result = await response.json();
    if (version !== deviceLoadVersion) return;
    devices = result.devices;
    $('custom-server-url').value = result.customServerUrl || '';
    $('custom-server-url').hidden = !result.customServerUrl;
    message(
      $('custom-server-url-status'),
      result.customServerUrl
        ? 'Configured baseUrl, also used for device image URLs. Ensure it is reachable from your device and its port matches the published Network port.'
        : 'Custom server URL unavailable. Set baseUrl in the add-on Configuration to a device-reachable server origin, including the published Network port if needed, without /api or an ingress path. This also configures device image URLs. Restart the add-on.',
    );
    renderDevices();
    message(
      $('device-status'),
      devices.length
        ? `${devices.length} device(s)`
        : 'No devices connected yet.',
    );
  } catch (error) {
    if (version !== deviceLoadVersion) return;
    $('custom-server-url').value = '';
    $('custom-server-url').hidden = true;
    message(
      $('custom-server-url-status'),
      'Custom server URL unavailable. Refresh devices to retry.',
      true,
    );
    message(
      $('device-status'),
      `Could not load devices: ${error.message}`,
      true,
    );
  }
}
$('reload-devices').addEventListener('click', loadDevices);
$('screens').addEventListener('click', updateLinks);
window.addEventListener('beforeunload', (event) => {
  if (dirty) {
    event.preventDefault();
    event.returnValue = '';
  }
});

async function initialize() {
  try {
    const response = await request('api/config/screens');
    receiveScreens(await response.json());
    $('workspace').hidden = currentSection !== 'screens';
    selectScreen(screens.length ? 0 : -1);
    updateLinks();
    message($('status'), 'All changes saved');
    await loadDevices();
    await loadCalendars();
  } catch (error) {
    message(
      $('status'),
      `Could not load screens: ${error.message}. Reload this page to retry.`,
      true,
    );
  }
}
initialize();
