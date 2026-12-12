# WingPulse

*Français : [README.fr.md](README.fr.md)*

WingPulse is a plugin for the SC Telemetry Deck app for Star Citizen. Each player shares **their own** vitals
(health in steps, stance including "downed") with the allies in their group, through an **end-to-end encrypted**
relay. The org's medic sees who needs them.

- Medic and backup requests are always manual.
- Never a position, a target, a ship or a remote action.
- The plugin only reads your own data, read-only, through the app.

> This is an unofficial Star Citizen fan site, not affiliated with the Cloud Imperium group of companies. All content
> on this site not authored by its host or users are property of their respective owners.
>
> Official Star Citizen site: [robertsspaceindustries.com](https://robertsspaceindustries.com)

## Contents

- [Provided as is](#provided-as-is)
- [What WingPulse does not protect](#what-wingpulse-does-not-protect)
- [For players](#for-players)
  - [Prerequisites](#prerequisites)
  - [Install the plugin](#install-the-plugin)
  - [Stream Deck keys](#stream-deck-keys)
- [For group leads](#for-group-leads)
- [For orgs: host a relay](#for-orgs-host-a-relay)
- [For developers](#for-developers)
- [License](#license)

## Provided as is

WingPulse is provided as is, with no warranty ([MPL 2.0](LICENSE)). The author hosts no relay for orgs and provides
no guaranteed support. Each org hosts its relay as it wants and answers for it.

If you need to, you can still report a bug or suggest an idea in the
[issues](https://github.com/Sokren/wingpulse/issues), or ask a question in the
[discussions](https://github.com/Sokren/wingpulse/discussions).

## What WingPulse does not protect

- **Metadata**: whoever hosts the relay sees your IP address, when you connect, and the group size. They are
  answerable under their own country's law (in Europe, the **data controller** under the GDPR). The author of
  WingPulse receives no data.
- **The past**: a removed player can still re-read what they had already received.
- **Lies**: a member can report false values about themselves. Every frame is signed: we know who lied, but cannot
  prevent it.
- **Modified versions**: the fixed format stops clumsy modifications, not a determined cheater. **This is not an
  anti-cheat.**

## For players

### Prerequisites

- The SC Telemetry Deck app, **0.4.0 or later**.
- Its portable version (it ships Node), or Node 24 or later installed on your PC.

### Install the plugin

1. Download `WingPulse-<version>.zip` from the repository's **Releases** page.
1. Check its fingerprint against the one in the release notes. In PowerShell, in the zip's folder:

   ```powershell
   Get-FileHash WingPulse-<version>.zip -Algorithm SHA256
   ```

1. Close the app.
1. Next to the app launcher, create a `plugins` folder if there is none.
1. Copy the `WingPulse` folder from the zip into `plugins`. You get `plugins\WingPulse\plugin.json`.
1. Start the app, **Plugins** tab: WingPulse shows up. Read what it asks for, then enable it.
1. Open its tab: create a group (lead) or paste the invite link you received.

Every day, the plugin checks for a new version on your group's relay. It downloads nothing. It only shows
announcements signed by the author.

### Stream Deck keys

The optional Stream Deck extension adds medic, backup and presence keys, and a dial for the requests on a
Stream Deck +.

1. Double-click `WingPulse-StreamDeck-<version>.streamDeckPlugin` to install it in Stream Deck.
1. In SC Telemetry Deck, create an external token and tick **Query WingPulse**.
1. Drag a WingPulse key onto your Stream Deck, then paste the token into its settings. All the keys share it.

Press a key to ask for a medic or backup. Hold it for 1 second to cancel your request: a bar fills at the bottom of
the key.

> **Note:** Stream Deck deletes an extension's settings when you reinstall it. After you install a new version of the
> extension, paste the token again.

## For group leads

To create a group, you need a relay address, for example `relay.my-org.com`. Your org gives it to you. Players have
nothing to type: the address is in the invite link.

## For orgs: host a relay

The relay passes the group's encrypted frames along without being able to read them. It stores nothing and writes
no logs.

- **Cloudflare** (recommended): [step-by-step guide](docs/guides/relais-cloudflare.en.md), with a guided install
  (`npm run install:relay`).
- **VPS** (Docker and Caddy) or the lead's PC: [relay/node/DEPLOYMENT.en.md](relay/node/DEPLOYMENT.en.md).

## For developers

| Folder | Role |
|---|---|
| `core/` | Protocol v1 in pure TypeScript (WebCrypto and `Uint8Array`, no Node or Cloudflare API) |
| `relay/node/` | Relay for a VPS or the lead's PC (`ws`, TLS) |
| `relay/cloudflare/` | Cloudflare relay (Worker and Durable Object with Hibernation, no logs) |
| `plugin/` | App plugin: app stream, group engine, local page |
| `streamdeck/` | Stream Deck extension: medic, backup and presence keys |
| `docs/spec/` | Protocol spec, architecture, test vectors (French) |
| `docs/guides/` | Step-by-step guides, FR / EN |
| `tools/` | Test vectors, packaging, relay install, deployment and test |

Commands (Node 24 or later):

```sh
npm install
npm test            # core, relays, plugin, extension, tools
npm run typecheck   # strict tsc
npm run vectors    # regenerates the test vectors, then run npm test again
npm run relay       # local relay (127.0.0.1:8787)
npm run plugin:zip  # plugin package
```

## License

[MPL 2.0](LICENSE). The license does not cover the name "WingPulse": a modified version must use another name.

**Logo and icons:** © Sokren, all rights reserved. They are not covered by the project's license: you may not reuse them, including in a fork (use your own icon). This covers `assets/icone/` (`wingpulse-formation.svg`, `wingpulse-petit.svg`), `plugin/ui/logo.svg`, `plugin/ui/favicon.svg` and the Stream Deck extension icons drawn from the logo (`imgs/plugin*.png`, `imgs/category*.png`, `ui/logo.svg` in the package, made by `tools/package-streamdeck.mjs`).
