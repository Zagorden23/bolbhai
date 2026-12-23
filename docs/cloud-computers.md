# Computers: cloud mode and own-computer mode

In Act mode, BolBhai's `desktop` tool works on one computer at a time. Each user chooses which one, in **Karjak Live → My Computer** or in **Settings → Computer for BolBhai**. The choice applies at once on all their devices.

| | Cloud computer | My own computers |
|---|---|---|
| What it is | A private Linux desktop with Chrome, one per user | The user's own Windows PCs, Macs, Linux computers and Android phones or tablets, up to 10 |
| To install | Nothing | `bridge/bolbhai-bridge.mjs` (needs Node.js 18+; Android uses `adb` from a PC or Termux) |
| Works from | Any phone, tablet or laptop with a browser | Any browser; the device must be on |
| The user can take control from BolBhai | Yes, from any signed-in device | Yes, press Control next to a connected device, from any signed-in device |
| OpenCode and Antigravity models | No | Yes, if installed on that computer |
| Files tool | No | Yes on Windows, macOS and Linux; no files tool on Android |

The cloud computer is the starting choice, because it needs nothing installed. If the server has no cloud set up, only own computers are offered. Chat, Research, Create and Guide need no computer at all.

## How it fits together

```
 phone / laptop ── sign in, start, pass ──▶ BolBhai server (Render) ── start, pause, erase ──▶ Azure
       │                                        │        ▲
       │                                  clicks, keys,  │ long poll (HTTPS, outgoing only)
       │                                  screenshots    │
       │                                        ▼        │
       └── live video, mouse, keyboard ──▶ cloud computer   own PC with the bridge
              (WebSocket, direct)
```

- **Live video never passes through the BolBhai server**, which is too small for it. The server gives the browser a pass that lasts up to an hour, and the browser connects to the cloud computer directly.
- **Several devices** can watch the same cloud computer. One can hold control. When another takes it, the first one goes back to watching.
- **The AI waits while the user has control.** The cloud desktop refuses its input, and the AI is told to ask for control back.

| Part | File |
|---|---|
| Mode, list of own computers | `server/src/services/computers.js`, `server/src/models/Device.js` |
| Start, pause, erase, limits, AI actions | `server/src/services/cloudComputer.js`, `server/src/models/Cloud.js` |
| Azure calls | `server/src/services/azureSandbox.js` |
| Sign-in to Azure without a password | `server/src/services/cloudIdentity.js` |
| Input format of the cloud desktop | `server/src/services/cloudInput.js` |
| Own devices, any OS | `server/src/services/desktopBridge.js`, `bridge/bolbhai-bridge.mjs` |
| Remote control of an own device | `server/src/routes/bridge.js`, `client/src/components/DeviceControl.jsx`, `client/src/lib/deviceControl.js` |
| Live screen in the browser | `client/src/lib/cloudScreen.js`, `client/src/components/ComputerStage.jsx` |
| Installable app assets | `client/public/manifest.webmanifest`, `client/public/icon-*.png` |
| Disk image of the cloud computer | `cloud/image-setup.sh`, `cloud/build-image.mjs` |

## Limits

They are constants at the top of `cloudComputer.js`:

- 60 minutes a day per user, 50 hours a month for everybody together, 5 computers running at once. The monthly limit is about what Azure's free monthly allowance covers at this size (1 vCPU, 2 GiB).
- Paused after 5 minutes without use. Paused time is not counted.
- Erased 24 hours after a pause, with all files and sign-ins on it.

Azure also pauses and erases by its own timers, so nothing keeps running if the BolBhai server is asleep.

## Security

- Each user has their own isolated sandbox. The key of its desktop is stored encrypted (AES-256-GCM) and never sent to a browser; browsers only get passes for watching or for control.
- The sandbox can reach only web ports 80 and 443. Azure's traffic inspection is off, so encrypted pages stay private.
- The server stores no Azure password. It signs a five-minute note with its own key, and Azure checks it against the public key at `/.well-known/openid-configuration`. That identity can manage only this one sandbox group.
- Bridge tokens are stored only as hashes. Each device has its own, and removing a device stops its bridge at once. Remote-control screenshots pass through the server unstored.
- Deleting an account also erases its cloud computer and its list of PCs.
- The cloud computer runs in the BolBhai owner's Azure account, so the app tells users to do banking and other very private things on their own device.

## Setting up the cloud

1. In a region that has Azure Container Apps Sandboxes, create a resource group and a sandbox group (`Microsoft.App/sandboxGroups`).
2. Give your own login the role *Container Apps SandboxGroup Data Owner* on that group and run `node cloud/build-image.mjs`. It prints the image id.
3. Create a user-assigned managed identity with the same role on that group only. Add a federated credential: issuer = the app's public address (`APP_URL`), subject = `bolbhai-server`, audience = `api://AzureADTokenExchange`.
4. Set these on the server and restart it:

| Variable | Value |
|---|---|
| `AZURE_SANDBOX_ENDPOINT` | `https://management.<region>.azuredevcompute.io` |
| `AZURE_SANDBOX_GROUP` | `/subscriptions/…/resourceGroups/…/sandboxGroups/…` |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` | Tenant, and client id of the managed identity |
| `CLOUD_IMAGE_ID` | From step 2 |

On a developer PC, set `AZURE_USE_CLI=1` instead of the client id to use the signed-in `az` command.

Two traps: Azure silently ignores lifecycle settings with the wrong names (see `azureSandbox.js`), and changing `JWT_SECRET` makes the stored keys unreadable. After changing it, running cloud computers have to be erased and started again; the signing key renews itself.

## Known limits

- One server instance only: the bridge queue, the passes and the run buffer are kept in memory. An open chat run survives a dropped connection for up to 10 minutes without a listener.
- Any signed-in browser can watch and control. iPhone and iPad can only be the remote: iOS and iPadOS let no app control their screen.
- The bridge drives Windows, macOS, X11 Linux and Android (over ADB). Wayland does not allow a bridge to move the pointer, and Android has no `files` tool.
- Autopilot does not use a computer, because nobody is there to watch or stop it.
