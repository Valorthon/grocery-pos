# Grocery POS: LAN terminals and phone access

For the store owner and the vendor. The main PC is the store PC where Grocery
POS is installed. A **terminal** is another Windows PC with Google Chrome on
the shop network that sells through the main PC. Use a **phone** only for the
admin side (reports, products, settings), never for selling.

Steps marked **(vendor)** need the installer bundle; everything else the
owner can do.

## 1. Prepare the network

1. Give the main PC a **fixed LAN address** that never changes, for example
   `192.168.1.10`. Best: a DHCP reservation for the main PC in the router's
   settings. Otherwise set a static IP in Windows (Settings > Network &
   internet > the adapter > IP assignment > Edit). It must be a private
   address (`192.168.x.x`, `10.x.x.x` or `172.16.x.x`–`172.31.x.x`).
2. Set the main PC's network to **Private** (Settings > Network & internet >
   the adapter > Network profile type: Private). On a Public network the
   terminals cannot connect.
3. Every terminal and phone joins the **same network** (same router or
   switch, same Wi-Fi), so its address starts the same way as the main PC's
   (for example `192.168.1.x`).

## 2. Turn the LAN on (vendor)

Run the installer from the bundle folder in Windows PowerShell as
administrator, with the fixed address from step 1:

```powershell
powershell -ExecutionPolicy Bypass -File .\Install.ps1 -ManifestSha256 <hash> -Mode install -AdminUsername <name> -LanIp 192.168.1.10
```

On an existing installation use `-Mode repair -LanIp 192.168.1.10` instead.
Repairs and upgrades keep the address. `-LanIp none` (with `-Mode repair`)
turns the LAN off again.

- The address must already be on one of the main PC's network adapters;
  otherwise the installer refuses and changes nothing.
- Changing the address later is only possible with `-Mode repair`, and is
  refused while any shift is open or any terminal has an active offline
  lease: close every shift and let every terminal sync first. After a
  change, every terminal must rejoin (section 4) and an admin sets each
  terminal's label again.
- Afterwards run **Check Grocery POS**: **LAN network** and **LAN
  terminals** should be OK.

## 3. Add a Windows terminal

On the **main PC**:

1. Start menu > **Make terminal package** (answer Yes to the administrator
   prompt). Pick a folder, for example a USB drive.
2. When it is done it shows the folder and a **certificate thumbprint**.
   Write the thumbprint down or leave the message open.

On the **terminal** (Windows with Google Chrome):

1. Copy the package folder (`GroceryPOS-terminal-<LAN IP>`) to the terminal,
   for example to `C:\GroceryPOS-terminal`. Keep it there: rejoining uses it.
2. In that folder, double-click **Join Grocery POS.cmd** and answer Yes.
   Its first line names the package folder. The same step joins a new
   terminal, rejoins one after a new certificate, and changes nothing on a
   terminal that is already up to date.
3. The script shows the certificate thumbprint before trusting it. It must
   be **exactly the same** as the one the main PC showed. If it differs,
   stop and make a new package.
4. The script also sets the terminal's clock to follow the main PC and
   creates three shortcuts: **Grocery POS**, **Grocery POS help** and
   **Rejoin Grocery POS**.
5. Open the **Grocery POS** shortcut. Always use it: it opens Chrome's
   normal profile. **Never** use a Guest or Incognito window and never clear
   the browsing or site data for the POS address: the terminal would lose
   its label, parked tickets and any offline cash sales not yet synced.
6. Before the first shift on this terminal, an admin logs in **on this
   terminal** and saves its label (for example "Lane 2") in Admin > Store
   settings > **This terminal**. A cashier cannot open a shift on a terminal
   without a saved label.

`README.txt` in the package repeats these steps.

## 4. Rejoin terminals

Every terminal must rejoin, right away, after:

- **Renew local certificate** was run on the main PC;
- an upgrade or repair that printed **"Rejoin every terminal"**;
- a change of the main PC's LAN address (section 2);
- a replacement main PC, or a restore that printed **"Rejoin every
  terminal"**.

Terminals cannot connect until they rejoin. Steps:

1. On the main PC run **Make terminal package** again (section 3).
2. On every terminal, copy the new package **over** the old folder (same
   place), then double-click **Rejoin Grocery POS** and answer Yes. Compare
   the thumbprint as when joining.

A terminal without the **Rejoin Grocery POS** shortcut (joined before it
existed) double-clicks **Join Grocery POS.cmd** in the new package instead.
If the package is older than the main PC's certificate, the script says
"This package is out of date" and names the folder to copy the new package
over; nothing is changed.

## 5. Remove a terminal

On the terminal, in an administrator window in the package folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\JoinTerminal.ps1 -Mode leave
```

It removes the store's certificate, the three shortcuts and the copy of the
help from that PC. Close
its shifts and let its offline cash sync first. The clock setting stays.
Run it from the package this terminal joined with (or a newer one): an
older package's script leaves the "Grocery POS help" shortcut and its copy.

## 6. Phone for admin access (Android)

Use a phone only for the admin side. Never save a terminal label in Store
settings on a phone, so it cannot open a shift, and never log in on it with
a selling (cashier) account.
Menu names differ between phone makers and Android versions; look for
similar words (use the Settings search for "certificate").

1. Connect the phone to the shop Wi-Fi (the same network as the main PC).
2. Copy `root.crt` from the latest terminal package to the phone (USB
   cable, or a USB drive with an adapter).
3. Install it: Settings > Security (sometimes "Security & privacy" > "More
   security settings", or "Encryption & credentials") > **Install a
   certificate** > **CA certificate**. Accept the warning and pick
   `root.crt`. The phone may ask you to set a screen lock first.
4. Open Chrome on the phone and go to `https://<LAN IP>:1443`, for example
   `https://192.168.1.10:1443`. There must be no certificate warning; never
   continue past one.
5. Log in with an admin account. Log out when done, and keep the phone
   locked: anyone holding it is logged in.

After **Renew local certificate**, or any other time terminals must rejoin
(section 4), the phone needs the new certificate too: remove the old one
(Settings > Security > **Trusted credentials** (or "View security
certificates") > **User** tab > the Grocery POS certificate > Remove), then
install `root.crt` from the new package as in step 3.

## 7. Troubleshooting

See the help guide (Start menu > **Grocery POS help**):

- [LAN terminals cannot connect](../diagnostics/RECOVERY.md#lan-terminals-cannot-connect)
- [LAN address changed](../diagnostics/RECOVERY.md#lan-address-changed)
- [Terminal lost its label or offline cash](../diagnostics/RECOVERY.md#terminal-lost-its-label-or-offline-cash)
- [Terminal clocks](../diagnostics/RECOVERY.md#terminal-clocks)
- [Local certificate authority](../diagnostics/RECOVERY.md#local-certificate-authority)
