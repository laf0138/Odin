# Getting ODIN onto the phone

Two deployments, not one. They solve different problems and both are worth having.

| | Tailscale | Field box (Pi Zero 2 W) |
|---|---|---|
| Use | Home, truck, anywhere with signal | Match day, no signal, no cell |
| Private | Only your tailnet devices | Nothing leaves the range bag |
| Needs internet | Yes, to establish a connection | Never |
| Serves sensors | No | Yes, same origin |
| Effort | ~15 minutes | An afternoon plus hardware |

The reason both exist: Tailscale is the easy path but it needs its coordination
server to bring a connection up, which is exactly what you will not have at a
remote range. The field box has no such dependency because the phone talks
only to the Pi.

---

## Why any of this is necessary

The app must be served over HTTPS. Not for secrecy, but because browsers gate
three things behind a *secure context*:

- service worker registration, which is what makes it work offline
- geolocation, for latitude and azimuth
- device orientation, for compass heading

`http://192.168.1.83:3000` is **not** a secure context. `localhost` is, but the
phone cannot reach the Mac's localhost. So a plain LAN address gives you a page
that loads and then dies the moment you lose Wi-Fi.

The second constraint follows from the first: **an HTTPS page may not fetch an
HTTP endpoint.** No flag, no header, no workaround. A probe on the hotspot
serving `http://192.168.4.1/sensors.json` is unreachable from an HTTPS page.
That single rule is what makes the field box serve the app as well as the data.

---

## Path A — Tailscale

1. Install Tailscale on the iMac and the iPhone, sign both into the same tailnet.
2. On the Mac, enable HTTPS certificates in the Tailscale admin console (DNS →
   HTTPS Certificates).
3. Start the app: `npm run build && npm run start`
4. Publish it to the tailnet:

   ```
   tailscale serve --bg 3000
   ```

   That gives a URL like `https://your-mac.your-tailnet.ts.net`, reachable only
   by your own devices and carrying a real certificate.
5. On the iPhone, open that URL in Safari, then Share → **Add to Home Screen**.

Once installed, the service worker keeps the app running offline. Solutions,
profiles and sessions all work with the phone in airplane mode. Only the first
load, and any later update, needs the tailnet up.

What this does not do: reach a sensor probe. The probe would have to be on the
tailnet too, with its own certificate.

---

## Path B — the field box

A Pi Zero 2 W in the range bag running as a Wi-Fi access point, serving the app
and the sensor data from one origin.

### Shape

```
   iPhone  ──Wi-Fi──▶  Pi Zero 2 W (AP, 192.168.4.1)
                        ├── https://odin.box/            the app
                        ├── https://odin.box/sensors.json wind, air, ammo
                        ├── anemometer  (UART or I2C)
                        └── ammo probe  (DS18B20 in the ammo box)
```

Same origin for app and data means no mixed content, no CORS, and a valid
certificate means the service worker registers and GPS works. Nothing needs the
internet, ever.

### Steps

1. **Static AP.** hostapd + dnsmasq, SSID of your choosing, fixed IP
   192.168.4.1. Give it the hostname `odin.box`.
2. **Local certificate authority.** Generate a CA once, sign a certificate for
   `odin.box`, serve it from nginx or Caddy. Keep the CA key on the Mac, not the
   Pi.
3. **Trust the CA on the iPhone.** AirDrop the CA certificate, install the
   profile, then Settings → General → About → Certificate Trust Settings and
   enable full trust. This is the one fiddly step and it is done once.
4. **Deploy the app.** Copy the built output to the Pi and serve it as static
   files behind the same certificate.
5. **Sensor endpoint.** A small service reads the sensors and writes
   `/sensors.json` in the schema below, once a second or so.
6. **On the phone.** Join the Pi's Wi-Fi, open `https://odin.box`, Add to Home
   Screen. In the app's Sensor Link panel set the endpoint to `/sensors.json`
   and press Connect.

### Sensor payload

`public/sensors.example.json` is the contract and is parsed by the same code the
app uses. Minimum useful payload:

```json
{
  "at": "2026-08-30T14:03:11Z",
  "wind": { "speedMph": 8.4, "gustMph": 14.1, "fromDeg": 275 },
  "air":  { "temperatureF": 46.2, "pressureInHg": 24.08, "humidityPct": 31 },
  "ammo": { "temperatureF": 68.5 }
}
```

Every field is optional; send what you have. The parser accepts mph, m/s, knots
and km/h; Fahrenheit and Celsius; inHg and hPa; nested or flat keys. Readings
outside physical bounds are discarded rather than clamped, so a failing sensor
goes quiet instead of quietly lying.

`fromDeg` is a true compass bearing the wind blows **from**. The app converts it
to a clock position using the azimuth on the Position panel, so the bearing must
be true north referenced, not magnetic, or the clock will be off by the local
declination.

### Sampling rate and the shear detector

The gust-front detector needs at least two samples inside its window, which
defaults to three seconds. Poll once a second. Slower than that and a front
boundary passes between samples; much faster mostly costs battery.

### Ammo probe placement

Powder temperature is what matters, and it is reached through the case. A
DS18B20 taped to a dummy round in the middle of the ammo box tracks the real
charge temperature far better than one clipped to the box wall, which follows
air temperature instead. Give it the same acclimation time as the ammunition.

---

## Order of work

1. Tailscale first. It is short, and it gets the app on the phone tonight so the
   rest can be tested against something real.
2. Field box next, starting with the AP and the certificate. Serve the app
   before wiring any sensor, so a failure is unambiguous.
3. Ammo probe before the anemometer. It is one wire, it needs no calibration,
   and powder temperature is worth more mils than wind at the ranges where you
   have time to read an instrument.
