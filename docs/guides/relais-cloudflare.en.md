# Hosting the WingPulse relay on Cloudflare: step-by-step guide

*Version française : [relais-cloudflare.fr.md](relais-cloudflare.fr.md)*

This guide is for **the person in the org** who hosts the relay for their group. Allow half an hour the first time.
You do not need to know how to program, but you will type a few commands.

The relay passes the group's frames along without being able to read them: they are end-to-end encrypted. It stores
nothing and writes no logs. It is **your** relay, on **your** account and **your** domain: the WingPulse author has
no access to it. WingPulse is provided as is, with no hosting and no support: your org runs its relay and answers
for it.

## The fastest way: guided install

Once the account exists and the domain is active on Cloudflare (steps 1 and 2), and the tools are installed (steps 3
and 4), one command does the rest, asking its questions one at a time. Run it **in the `wingpulse` folder**:

```sh
npm run install:relay
```

It first asks for the language: `1` for English (the default), `2` for French.

It checks the PC and the domain, links your account (the browser opens), deploys the relay, creates the rate
limiting rule (it asks for a Cloudflare token and explains how to create it; the token is never written anywhere),
waits for the certificate, plays a test group and gives you the address to pass on to the lead.

- Check without deploying anything: `npm run install:relay -- relay.my-org.com --check`
- Relay already deployed, rate limiting only: `npm run install:relay -- relay.my-org.com --rate-limit-only`
- Without the language question: add `--en` or `--fr`.

Each step is detailed below, to understand it or do everything by hand.

## What you need

| What | Why | Cost |
|---|---|---|
| A Cloudflare account | Hosts the relay | Free (paid plan advised later, step 7) |
| A domain name for the org (e.g. `my-org.com`) | The relay gets an address of yours, never a public Cloudflare address | A few euros a year at a registrar |
| A PC running Windows, macOS or Linux | To run the deployment | — |
| The WingPulse code | It is public on GitHub: step 4 gets it | Free |

## Step 1: create the Cloudflare account

1. Go to [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up) and create an account.
2. Confirm your email address.
3. Turn on two-factor authentication: *My Profile* → *Authentication* → *Two-Factor Authentication*. This account
   controls your group's relay: protect it.

## Step 2: put the org's domain on Cloudflare

The relay needs an address on your domain, for example `relay.my-org.com`. For that, Cloudflare must manage the
domain.

1. In the dashboard: *Add a domain*, enter `my-org.com`, choose the **Free** plan.
2. Cloudflare imports the existing DNS records. Check them, then continue.
3. Cloudflare gives you **two name servers** (e.g. `ada.ns.cloudflare.com` and `bob.ns.cloudflare.com`). At your
   registrar (where you bought the domain), replace the current name servers with these two.
4. Wait until Cloudflare shows the domain as **Active** (from a few minutes to 24 h). An email lets you know.

Now pick the relay's name: a subdomain that does not exist yet, for example `relay.my-org.com`. **Do not create it**
in DNS: the deployment does it for you (step 5).

## Step 3: install the tools on your PC

1. **Node.js 24 or later**: download the LTS version from [nodejs.org](https://nodejs.org) and install it with the
   default options.
2. **Git** (optional, only if you prefer to clone the repository): [git-scm.com/downloads](https://git-scm.com/downloads),
   default options.
3. Open a terminal (Windows: *PowerShell*; macOS: *Terminal*) and check:

```sh
node --version
```

It must show `v24` or later.

## Step 4: get the code

Take a published version: it is tested, and its release notes describe it.

1. On the repository's **Releases** page, download **Source code (zip)** of the latest version.
1. Unzip it where you want to keep the code (for example your Documents), and rename the folder `wingpulse`.
1. In the terminal, go into that folder, then:

   ```sh
   npm install
   ```

With Git, you can also clone the repository and switch to the latest version (replace `v0.2.1` with it):

```sh
git clone https://github.com/Sokren/wingpulse.git
cd wingpulse
git checkout v0.2.1
npm install
```

`npm install` downloads the tools needed, including `wrangler`, Cloudflare's tool. It takes a minute.

**Run every command that follows in this `wingpulse` folder.** If you open a terminal again later, go back to it
first, for example `cd $HOME\Documents\wingpulse` (PowerShell). Outside this folder, `npm` answers
"Could not read package.json".

## Step 5: deploy the relay

1. Link the tool to your Cloudflare account (once):

```sh
npx wrangler login
```

   Your browser opens: sign in to Cloudflare and click **Allow**.

2. Check first without deploying anything (use your relay name):

```sh
npm run deploy:cf -- relay.my-org.com --check
```

   The output ends with “Essai réussi” (dry run passed).

3. Deploy for real:

```sh
npm run deploy:cf -- relay.my-org.com
```

   At the end: “Relais déployé : wss://relay.my-org.com/v1/…” (relay deployed). Cloudflare created the subdomain and
   its certificate. The first connection can take a few minutes while the certificate gets ready.

What the script guarantees: never a `*.workers.dev` address, no logs (*Logs*, *Traces*, *Logpush* off). Your domain
is not written in any file of the repository.

## Step 6: rate limiting (5 minutes, do not skip)

Without a limit, anyone who knows the relay's address can flood it.

1. Dashboard → your domain → *Security* → *Security rules* → *Create rule* → *Rate limiting rules*
   (older dashboard: *Security* → *WAF* → *Rate limiting rules*).
2. Name: `WingPulse relay`.
3. *If incoming requests match*: *Hostname* **equals** `relay.my-org.com`.
4. *With the same characteristics*: **IP**.
5. *When rate exceeds*: **10** requests per **10 seconds**.
6. *Then take action*: **Block**, for **10 seconds**.
7. *Deploy*.

The free plan allows only one rule of this kind: this is the one. Joining the group costs one request; frames then
go through the connection already open, and are not counted.

## Step 7: choose the plan

- **Free**: 100,000 requests a day, plenty for a group (10 players for 3 h ≈ 1,800 requests). Beyond that, the relay
  **stops dead** until the next day. A malicious person who knows the address can use up this quota on purpose.
- **Workers Paid** ($5/month): take it as soon as the relay's address travels outside a small circle of trust.
  *Workers & Pages* → *Plans*.

## Step 8: check with a real test group

From the `wingpulse` folder:

```sh
npm run relay:test -- relay.my-org.com
```

The script plays three simulated players against your relay (group creation, waiting room, admission, requests,
removal). Everything must pass.

## Step 9: use it in the plugin

In the WingPulse page of the app, the lead creates the group with the relay address: `relay.my-org.com` (no
`https://` or `wss://`). Players type nothing: the address is in the invitation link.

## Later

**Update the relay** (new WingPulse version): download the new version's **Source code (zip)** (step 4) and unzip
it in a new folder. In that folder:

```sh
npm install
npm run deploy:cf -- relay.my-org.com
```

With Git: `git fetch --tags`, `git checkout v<version>`, `npm install`, then the same `deploy:cf` command.

**Check your relay's version**: open `https://relay.my-org.com/v1/relay` in a browser. It answers for example
`{"relay":"0.3.0","protocol":1}`. `npm run relay:test` also shows it first, with the plugin version your relay
announces. A “404” page: your relay predates 0.2.0, update it.

**Announced plugin version**: your players see “⬆ x.y.z” in their page when a new version exists. Nothing is
downloaded automatically. Each version of the code carries the author's signed announcement
(`docs/releases/latest.json`): every deployment announces it on its own, and the plugin refuses any announcement the
author did not sign. Give your players that version's zip.

To announce a version without updating the code, copy the three values `LATEST_VERSION`, `LATEST_SHA256` and
`LATEST_SIG` from its release notes, then deploy again with them. In PowerShell:

```powershell
$env:LATEST_VERSION = "<version>"; $env:LATEST_SHA256 = "<fingerprint>"; $env:LATEST_SIG = "<signature>"
npm run deploy:cf -- relay.my-org.com --announce
```

On macOS or Linux: `LATEST_VERSION=<version> LATEST_SHA256=<fingerprint> LATEST_SIG=<signature> npm run deploy:cf -- relay.my-org.com --announce`.

**Shut the relay down** for good:

```sh
cd relay/cloudflare
npx wrangler delete --name wingpulse-relay
```

Then delete the subdomain in *DNS → Records* if it is still there.

## Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| “Domaine du relais attendu” (relay domain expected) | Address mistyped | Only the name: `relay.my-org.com`, no `https://` or `/` |
| “Jamais d'adresse workers.dev” (never a workers.dev address) | You gave a `*.workers.dev` address | Use a subdomain of **your** domain |
| `wrangler` asks you to sign in | Not linked to the account yet | `npx wrangler login` |
| Zone or domain error when deploying | The domain is not *Active* on Cloudflare yet, or it is on another account | Wait for activation (step 2); check you are signed in to the right account |
| The plugin cannot connect right after | Certificate still being issued | Wait a few minutes |
| The relay suddenly refuses everything late in the day | Free quota used up | Switch to *Workers Paid* (step 7); check rate limiting (step 6) |
| `npm` or `node` not found | Tools not installed, or terminal opened before installing | Redo step 3, then open a new terminal |
| `npm error ... Could not read package.json` | The terminal is not in the `wingpulse` folder | `cd` to the `wingpulse` folder (step 4), then run again |

Going further (internals, hibernation, jurisdiction): `relay/cloudflare/DEPLOIEMENT.md` (French). For a VPS instead
of Cloudflare: [relay/node/DEPLOYMENT.en.md](../../relay/node/DEPLOYMENT.en.md).
