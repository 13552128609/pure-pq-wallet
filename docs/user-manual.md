# PQ Wallet User Manual

中文版：[使用手册](使用手册.md)

PQ Wallet is a browser extension wallet for PQ-Chain. It uses only the quantum-resistant SLH-DSA signature scheme (FIPS 205). It works much like MetaMask: one recovery phrase manages several accounts, you can send transfers, and you sign when a web application (DApp) asks.

This manual covers beta version 0.6 (Chrome 116 or later, Firefox 128 or later). All screenshots come from the real extension running against a local test chain (`MANUAL=1 BROWSERS=chrome test/e2e.sh`). The recovery phrases, addresses and amounts in them are test data only.

> **Security notes**
> - The recovery phrase is the only way to restore the wallet. Anyone who has it can move all your funds. Write it on paper and keep it offline. Do not photograph it, take screenshots of it, or store it in cloud storage.
> - Nobody from PQ Wallet will ever ask for your recovery phrase or password.
> - Do not keep anything of value in the beta version.

## Contents

1. [Install the extension](#1-install-the-extension)
2. [Create a wallet](#2-create-a-wallet)
3. [Restore an existing wallet](#3-restore-an-existing-wallet)
4. [Connect to a network](#4-connect-to-a-network)
5. [Manage accounts](#5-manage-accounts)
6. [Example: send a transfer](#6-example-send-a-transfer)
7. [Use with web apps: connect, transact and sign](#7-use-with-web-apps-connect-transact-and-sign)
8. [Backup, import and export](#8-backup-import-and-export)
9. [Use the QR offline signer](#9-use-the-qr-offline-signer)
10. [Lock and unlock](#10-lock-and-unlock)
11. [FAQ](#11-faq)
12. [Signing helper (optional)](#12-signing-helper-optional)

---

## 1. Install the extension

The beta is not in the extension stores. You install it in developer mode. The development team provides the package (`pqwallet-chrome-<version>.zip` or `pqwallet-firefox-<version>.zip`, with a `SHA256SUMS` checksum file).

**Chrome / Edge / Brave**

1. Check the package first: in the folder that holds it, run `sha256sum -c SHA256SUMS` and make sure it prints OK.
2. Unzip it into a permanent folder. Do not move or delete that folder later.
3. Open `chrome://extensions` in the address bar and turn on "Developer mode" in the top right corner.
4. Click "Load unpacked" and choose the unzipped folder. The install worked if "PQ Wallet (dev)" and a version number appear in the list.
5. Click the puzzle icon in the toolbar and pin PQ Wallet. You can then open the wallet by clicking its icon.

![PQ Wallet loaded on the Chrome extensions page](img/manual-en/01-extensions-page.png)

To upgrade, overwrite the same folder with the new version, then click the reload button on the PQ Wallet card. Wallet data is stored in the browser and survives upgrades. However, **removing the extension deletes the wallet data**.

**Firefox**

1. Open `about:debugging#/runtime/this-firefox`.
2. Click "Load Temporary Add-on…" and choose the zip file.

Firefox removes temporary add-ons when the browser restarts, and the wallet data goes with them. Use this only for short tests.

---

## 2. Create a wallet

The first time you click the wallet icon, you see the page for creating or restoring a wallet.

![Opening the wallet for the first time](img/manual-en/02-welcome.png)

1. On the "New wallet" tab, click "Generate a 24-word recovery phrase". The wallet shows 24 English words, numbered in order.

   ![A generated 24-word recovery phrase](img/manual-en/03-new-mnemonic.png)

2. **Write the 24 words on paper, in order.** Check them once more when you are done.
3. When asked, type the word at a given position (for example "Enter word #7"). This shows that you wrote the phrase down.
4. Set an unlock password (at least 8 characters) and type it again to confirm. This password only unlocks the wallet in this browser. If you forget it, you can restore the wallet from the recovery phrase.
5. Click "Create wallet". The wallet is encrypted with Argon2id and AES-256-GCM and saved. This takes about 1 second.

![Entering the check word and setting a password](img/manual-en/04-confirm-word-password.png)

**Advanced: BIP39 passphrase.** Under "Advanced: BIP39 passphrase" you can set an extra passphrase (sometimes called the "25th word"). The same recovery phrase with a different passphrase gives completely different accounts. A lost passphrase cannot be recovered. If you are not familiar with it, do not use it.

---

## 3. Restore an existing wallet

If you already have a PQ Wallet recovery phrase (for example, on a new computer), choose "Restore wallet" on the first page:

1. Enter the recovery phrase of 12–24 words, separated by spaces. Upper/lower case and extra spaces are handled automatically.
2. Set an unlock password for this browser.
3. Click "Restore wallet".

![Restoring a wallet](img/manual-en/05-restore.png)

After you connect to a network, the wallet finds the accounts you used before. It checks accounts one by one, starting from account 0, until it finds 5 accounts in a row with no balance and no transactions.

---

## 4. Connect to a network

The wallet needs a PQ-Chain node. Click the "Network" button on the main page:

1. Enter a name (for example "PQ-Chain testnet") and the node's RPC address. A node on this computer can use `http://127.0.0.1:<port>`. Other nodes must use `https://`, and the browser asks whether the wallet may access that site. You can leave out `http://` or `https://`: local addresses (`127.0.0.1`, `localhost`) get `http://`, all others get `https://`.
2. Click "Connect and add".

![Adding a network](img/manual-en/06-add-network.png)

The wallet first checks that the node really is a PQ-Chain node and records its chainId and genesis block. It checks them again every time you switch networks or send a transaction. If the node's genesis block has changed (for example, it now serves a different chain), the wallet refuses to continue.

![Network added](img/manual-en/07-network-added.png)

Use the network drop-down in the top right corner to switch between networks.

---

## 5. Manage accounts

The blue card at the top of the main page shows the current account's name, address and balance. The current network is in the top right corner. The expand icon next to the network opens the wallet in a new tab, where the page is wider and long content is easier to read. The six buttons below are: "Send", "Receive", "Accounts", "Network", "Settings", "Lock".

The "Accounts" list shows all accounts on the current network (Account #0, #1, …) and their balances. The highlighted row is the selected account. Click the copy icon next to an address (in the list or at the top) to copy the full address; a message "Address copied: 0x…" appears at the bottom. QR signer accounts, signing helper accounts and imported accounts carry a tag, and have a trash icon in the lower right corner to remove them. Hover over an account to see its full address and derivation path.

![Account list](img/manual-en/08-accounts.png)

- **Add account**: derives the next account from the same recovery phrase (about 1 second).
- **Switch account**: click an account to select it. Transfers and site connections use the selected account.
- **Scan for used accounts**: runs the account discovery from a restore again.

![Two accounts, #0 selected](img/manual-en/09-two-accounts.png)

**Receive**: click "Receive" to see the current account's address as a QR code and in full. Click "Copy address" to copy it. Send the address or QR code to the payer. It only receives PQC and tokens on the current network (chainId).

![Receive](img/manual-en/28-receive.png)

PQ-Chain addresses look like Ethereum addresses (`0x` plus 40 hex digits), but they are computed from an SLH-DSA public key. The same recovery phrase gives different addresses on different networks (chainIds). This stops a signature made for one chain from being used on another.

### 5.1 Tokens (such as qUSDT)

The wallet can show, receive and send ERC-20 tokens such as qUSDT. Tokens are kept per network.

**Import a token**: in the "Tokens" card at the bottom of the "Accounts" page, open "Import token", enter the token's **contract address** and click "Import token". The wallet reads the token's symbol (such as qUSDT), name and decimals from the chain and then lists the current account's balance. It refuses, with the reason, an address in the wrong format, an address with no contract, a contract that is not an ERC-20 token, or a token that is already in the list. The bin icon next to a token removes it from the list (the balance on chain is not affected).

> Get token contract addresses only from trusted sources (the project's website, a block explorer). Anyone can deploy a token that also calls itself qUSDT; the wallet can only show the name the contract declares.

![The token list after importing qUSDT](img/manual-en/30-tokens.png)

**Receive tokens**: tokens use the same address as PQC. Copy the address or show the QR code on the "Receive" page.

**Send tokens**: on the "Send" page choose the token under "Asset", enter the recipient address and the amount (in that token), and click "Sign and send". The confirmation window shows "Token qUSDT (0x…)" and the amount in the token (such as "2.5 qUSDT"); the fee is still paid in PQC. Token transfers started by a website are shown the same way, as long as the token has been imported.

![Choosing qUSDT on the Send page](img/manual-en/31-send-token.png)

---

## 6. Example: send a transfer

This example sends 1.5 PQC from Account #0 to `0x0000…bEEF`.

**Step 1: Fill in the transfer.** Click "Send". Check that "From" is the account you want to use. Enter the recipient address and the amount (in PQC), then click "Sign and send".

![Entering the recipient address and amount](img/manual-en/10-send-form.png)

**Step 2: Check the confirmation window.** The wallet opens a separate confirmation window that lists everything in the transaction:

| Item | Meaning |
| --- | --- |
| From | Who made the request. For requests from the wallet itself it shows "PQ Wallet (this extension)"; for requests from a site it shows the site address |
| Network | Network name and chainId |
| From / To | Full addresses. Check the recipient character by character |
| Amount | Amount of PQC sent |
| Gas limit, Gas price, Max fee | The most this transaction can spend on fees. The real cost is usually lower |
| Nonce | The account's transaction sequence number |
| Signature | SLH-DSA-SHAKE-128s, about 8 KB per signature |

An SLH-DSA signature takes a few seconds. **The wallet starts signing while you read the confirmation window.** The bottom of the window shows "Pre-signing in the background… (read the transaction meanwhile)":

![Confirmation window: pre-signing](img/manual-en/11-confirm-signing.png)

When signing is done, it shows "Signature ready (4000 ms); sent as soon as you confirm" (the time varies):

![Confirmation window: signature ready](img/manual-en/12-confirm-ready.png)

**Step 3: Confirm.** If everything is correct, click "Confirm". The transaction is broadcast at once. If you click "Reject" or close the window, nothing is sent and the finished signature is discarded.

**Step 4: Check the result.** The wallet shows the transaction hash, the signing time and the transaction size. A few seconds later the transaction is included in a block and the balance updates.

After you click "Confirm", the confirmation window stays open. It shows "Transaction sent" and the transaction hash (which you can copy). Once the transaction is in a block, it shows "Transaction confirmed" and "Included in block #N". If execution fails, it shows "Transaction failed" in red. Click "Close" to close the window. Transactions started by a site work the same way.

![Transaction sent and confirmed](img/manual-en/29-confirm-sent.png)

![Transaction sent](img/manual-en/13-sent.png)

> The wallet rejects abnormal fees. If the node's gas price is more than 100 times the chain minimum, or the gas limit is unreasonable, the transaction is not signed.

---

## 7. Use with web apps: connect, transact and sign

PQ Wallet provides `window.pqchain` in web pages and announces itself to pages with the EIP-6963 standard. It does not take over `window.ethereum`, which MetaMask uses, so both wallets can be installed at the same time.

The examples below use the sample app in the repository (`examples/dapp`).

![Sample DApp](img/manual-en/16-dapp.png)

### 7.1 Connect a site

On the web page, click "Connect PQ Wallet" (the sample app's button reads “连接 PQ Wallet”). The wallet opens a confirmation window with the site address and the accounts you can choose. Select the accounts to share with the site and click "Confirm".

![Connection confirmation](img/manual-en/17-connect.png)

Once connected, the site can see only the account addresses you allowed, and it can **ask** you to sign. It cannot send any transaction or signature unless you click "Confirm" in the confirmation window. Sites that are not connected cannot reach the node through the wallet.

You can see and disconnect connected sites under "Settings" → "Connected sites".

### 7.2 Transactions started by a site

When a site starts a transaction, the confirmation window is the same as in section 6, and the "From" row shows the site address. For a contract call, the "Contract" row shows the address of the contract being called (for example a token contract). For common token operations, the wallet decodes each parameter. For example, the token transfer below shows the method `transfer(address,uint256)`, the real recipient and the amount. If the token has been imported in the Tokens list, amounts are shown in token units (such as "2.5 qUSDT"); otherwise they are shown in base units: for a token with 18 decimals, 1 token is shown as 1 followed by 18 zeros.

The wallet has the method definitions (ABIs) of the PQ-Chain contracts (PQToken, TokenFactory, PQVerifyDemo) and of common standards (ERC-20 mint/burn/permit and others, ERC-721, ERC-1155, Ownable, Pausable, multicall) built in; nothing needs to be imported. For these methods the confirmation window shows the method signature and each argument's name, type and decoded value; for example `createToken(string,string,uint256)` shows `name (string) "Moon Coin"`, `symbol (string) "MOON"`, `supply (uint256) 1000`. Methods are recognised by their signature, on any contract address and network.

![A token transfer started by a site](img/manual-en/18-dapp-token-transfer.png)

Pay special attention to these warnings:

- **Unlimited approval**: when an `approve` amount is unlimited, the wallet shows a red warning. The contract will be able to take your entire balance of that token.
- **Approval for all**: `setApprovalForAll(…, true)` lets the operator move all your NFTs in that contract.
- **Transferring or giving up contract ownership**: `transferOwnership` / `renounceOwnership`.
- **Batch call**: the wallet cannot show the operations inside a `multicall` one by one.
- **Unknown contract method**: the wallet cannot tell what the call does. Confirm only if you fully trust the site.
- **Sign transaction (no broadcast)**: once the site has the signed transaction, it can broadcast it at any time.

### 7.3 Sign messages (login and so on)

PQ-Chain has no ECDSA, so `personal_sign` and EIP-712 (`eth_signTypedData`) are not available in PQ Wallet. Sites should use `pq_signMessage`. The wallet shows the full text to be signed, the signing account and the network. Signing a message creates no transaction and costs no fee.

![Signing a message](img/manual-en/19-sign-message.png)

Message signatures use a different signing domain from transactions (`PQCHAIN/EVM/v1/<chainId>` plus a fixed prefix), so a signed message can never be used as a transaction. Contracts can verify such a signature with the on-chain precompile `0x…0901` (Solidity library `PQVerify`). In the picture below, the sample contract returns `true`, and `false` after one character is changed.

![Result of the contract verifying the signature](img/manual-en/20-dapp-result.png)

If a site asks you to sign a 32-byte hash, the window shows a red "Blind signing" warning: the wallet cannot show what the hash stands for. Confirm only if you fully trust the site.

---

## 8. Backup, import and export

Click the "Settings" button. The settings page has the following functions. Each of them needs the wallet password:

![Settings page](img/manual-en/14-settings.png)

- **Back up recovery phrase**: after you enter the password, the recovery phrase is shown and hidden again after 60 seconds. Do this where nobody is watching and no screen recording is running.

  ![Showing the recovery phrase](img/manual-en/15-reveal-mnemonic.png)

- **Import keystore**: imports a keystore file created by the chain's command-line tool `pqwallet` (you need that file's password). In the toolbar popup, clicking "Choose file" opens the import page in a new tab (the system file dialog would close the popup). There, choose the file, enter the password and click "Import". You can also paste the keystore contents (JSON) into the "or paste the keystore contents (JSON)" box. Imported accounts are tagged "Imported" and work on all networks. **They cannot be restored from the recovery phrase.** Export them separately before you delete the wallet.
- **Export the current account's keystore**: exports the current account as an encrypted file in `pqwallet` format. You must set a new password of at least 8 characters. The `pqwallet` command-line tool can use the exported file directly.
- **Delete the wallet from this browser**: removes all wallet data from this browser. Before you do this, make sure the recovery phrase is backed up.

**Language.** Under "Settings" → "Other" → "语言 / Language" you can choose "Same as browser", "中文" or "English". The default is "Same as browser", which follows the browser's language. This setting does not need the password.

**Appearance.** Under "Settings" → "Other" → "Appearance" you can choose "Same as system", "Light" or "Dark". The default follows the operating system's light/dark mode. Open confirmation windows switch too.

---

## 9. Use the QR offline signer

If you want the private keys completely off your online computer, you can keep them on a device that is **never online** (for example an old phone in airplane mode, or an old laptop) and let it do the signing. The browser wallet then holds only public keys. Signing requests and signatures travel by QR code (or copied text).

There are two offline signers:

- **Web signer**: `pqsigner-web-<commit>.zip`. Unzip it and open it with a local server on the offline device (see `README.txt` in the package).
- **Command-line signer**: `pqsigner`, for an offline computer. On the offline computer run `pqsigner init --generate`. A new recovery phrase is shown on screen. Write it down and confirm it, then set a signer password. The recovery phrase is encrypted and saved directly; no plain-text file is written. (If you already have a recovery phrase, use `--mnemonic-file file` and delete that file afterwards.) For usage, see [How the offline signer works, 3.1](离线签名器工作原理.md) (Chinese).

For how it works and its security, see [How the offline signer works](离线签名器工作原理.md) (Chinese). For the differences between the signing methods, see [Comparison of signing methods](签名方式比较.md) (Chinese).

### 9.1 Pairing

1. In the offline signer, create a wallet from a recovery phrase. It uses the same derivation rules as the browser wallet; it can be a different recovery phrase.
2. On the signer's "Export accounts" page, enter the chainId and the number of accounts, then click "Show accounts QR code".

   ![Exporting accounts from the signer](img/manual-en/21-signer-export.png)

3. In the browser wallet, go to "Settings" → "QR signer" and click "Connect QR signer". On the page that opens, scan the QR code on the signer with the camera, or paste the exported text.

   ![Pairing done](img/manual-en/22-pair-done.png)

After pairing, the account list shows accounts named "QR account #0", "QR account #1", tagged "QR".

### 9.2 Sign with the offline signer

When you send from a QR account (or a site asks for a signature), the confirmation window has an extra "Sign with the QR signer" section:

1. Scan the animated QR code in the confirmation window with the signer (a transaction request is usually 1 frame).

   ![Confirmation window showing the signing request QR code](img/manual-en/23-qr-request.png)

2. The signer shows who made the request, the signing account, the recipient, the amount and the fee. The signer **computes these itself** from the request; they do not depend on the browser. If everything is correct, click "Sign" on the signer.

   ![The signer showing what will be signed](img/manual-en/24-signer-review.png)

3. The signer shows the signature as QR codes (one signature is about 27 parts, shown in a loop). In the confirmation window, click "Scan the signature with the camera" and point the camera at the signer's screen. Missing a few frames is fine. You can also paste the signature text.

   ![The signer showing the signature QR code](img/manual-en/25-signer-signature.png)

4. When all parts are in, the wallet checks that the signature belongs to the transaction in the window. It shows "Complete signature received; it is valid" and the "Confirm" button becomes active. Click "Confirm" to send.

   ![The wallet received the signature](img/manual-en/26-qr-signature-received.png)

If you paste a signature for a different transaction, the wallet rejects it and "Confirm" stays disabled.

---

## 10. Lock and unlock

The wallet locks itself after 15 minutes of inactivity. You can also lock it at once with the "Lock" button on the main page (or "Lock" at the bottom of the settings page). When the wallet is locked, the private keys are cleared from memory, sites cannot see your accounts, and every signing request asks you to unlock first.

![Locked](img/manual-en/27-locked.png)

If a site sends a request while the wallet is locked, the confirmation window first shows a password box. After you unlock, it shows the transaction.

---

## 11. FAQ

**What if I forget the wallet password?**
Delete the wallet in "Settings" (this needs the password, so if you cannot do that, uninstall and reinstall the extension). Then restore from the recovery phrase and set a new password. Imported keystore accounts must be imported again from the original keystore files.

**Why is signing slower than in MetaMask?**
SLH-DSA is a hash-based quantum-resistant signature and needs a lot of computation. One signature takes about 2–5 seconds in the browser. The wallet signs ahead of time while you read the confirmation window, so the transaction is usually sent as soon as you confirm.

**Why are transactions so large (about 8 KB)?**
An SLH-DSA-SHAKE-128s signature is 7,856 bytes. This is the cost of quantum-resistant security. Fees are designed with this in mind.

**What if a site asks for `personal_sign` or MetaMask?**
PQ-Chain has no ECDSA accounts. Such sites need to switch to `pq_signMessage` and find the wallet through EIP-6963. You can give `sdk/pqbrowser.js` and the sample app to the site's developers.

**Can I use the same recovery phrase in MetaMask?**
No. PQ Wallet uses its own derivation rules (PQHD v1) to create SLH-DSA keys. They have nothing to do with MetaMask's ECDSA accounts. Do not use the same recovery phrase in both kinds of wallet.

**Accounts are missing on a new computer?**
Click "Scan for used accounts" below the "Accounts" list. If you used a BIP39 passphrase, you must enter the same passphrase when you restore.

**How do I change the language?**
Go to "Settings" → "Other" → "语言 / Language" and choose "Same as browser", "中文" or "English". By default the wallet follows the browser's language.

**How do I switch between light and dark mode?**
Go to "Settings" → "Other" → "Appearance" and choose "Same as system", "Light" or "Dark".

---

## 12. Signing helper (optional)

The signing helper `pqwallet-host` is a small program installed on your computer. It keeps its private keys in its own encrypted file, not in the browser. When the wallet needs a signature, it passes the request to the helper, and the helper sends back the signature. It signs about 2.5 times faster than the browser (about 1.8 seconds). The "Communicate with cooperating native applications" permission that Chrome mentions when you install the extension is for this helper. The wallet works fine without it.

For how it works and its security, see [How the signing helper works](本机签名助手工作原理.md) (Chinese).

### 12.1 Before you start

- **System**: only Linux for now (Chrome, Chromium; for Firefox see 12.7).
- **Helper program**: the `pqwallet-host` executable provided by the development team. Or build it yourself: you need Go 1.25, with the `pure-pq-wallet` and `pure-pq-chain` repositories in the same parent folder.
- **A new recovery phrase**: 12–24 words used only by the helper. **Do not use the browser wallet's recovery phrase.** Otherwise the helper accounts are the same addresses as the wallet's own accounts, and the list shows duplicates. The simplest way is to let the helper generate one in 12.3. Write it on paper and keep it safe; it is the only way to restore the helper accounts.

### 12.2 Install the program

Put the program in a permanent location and do not move or delete it later (the browser starts it by its absolute path):

```bash
mkdir -p ~/.local/bin
# Use the program provided by the development team:
install -m 755 pqwallet-host ~/.local/bin/pqwallet-host
# Or build it yourself in the pure-pq-wallet repository:
go build -o ~/.local/bin/pqwallet-host ./cmd/pqwallet-host
```

### 12.3 Create the helper's wallet

**Recommended: let the helper generate a new recovery phrase.** The plain-text recovery phrase is never written to disk:

```bash
~/.local/bin/pqwallet-host init --generate
```

1. The terminal shows 24 numbered words. Write them on paper in order, check them, and press Enter.
2. The screen (including the scrollback) is cleared. You are then asked for the words at two positions, to confirm that you wrote them down correctly. If you get one wrong, nothing is saved; just run the command again (you will get a new set of words).
3. When asked, enter the **helper password** twice (at least 8 characters; it has nothing to do with the browser wallet's password; nothing is shown as you type).
4. When you see `vault written to /home/<username>/.config/pqwallet-host/vault.json`, you are done.

Add `--words 12` to generate 12 words instead.

**Use an existing recovery phrase**: write it into a temporary text file (words separated by spaces), create the wallet from that file, then delete the file:

```bash
~/.local/bin/pqwallet-host init --mnemonic-file ~/helper-words.txt
shred -u ~/helper-words.txt
```

`rm` only removes the file name; the contents stay on the disk. `shred` overwrites the contents first. But on SSDs, USB sticks and copy-on-write file systems such as btrfs, even `shred` cannot guarantee the data is gone, so use `--generate` when you can. If the recovery phrase has a BIP39 passphrase, set the environment variable `PQ_PASSPHRASE` before you run the command.

The encrypted wallet is saved in `~/.config/pqwallet-host/vault.json` (readable only by the current user). If the file already exists, `init` refuses to overwrite it.

### 12.4 Register with the browser

1. On the PQ Wallet card at `chrome://extensions`, find the extension **ID** (32 lowercase letters) and copy it.
2. Run:

   ```bash
   ~/.local/bin/pqwallet-host install --chrome-extension-id <extension-id>
   ```

   The program writes three manifest files. They tell the browser where the helper is and that only PQ Wallet may call it:

   ```
   wrote ~/.config/google-chrome/NativeMessagingHosts/org.wanchain.pqwallet.json
   wrote ~/.config/chromium/NativeMessagingHosts/org.wanchain.pqwallet.json
   wrote ~/.mozilla/native-messaging-hosts/org.wanchain.pqwallet.json
   ```

3. **Quit the browser completely and open it again** so that it reads the new manifests.

The extension ID depends on the folder the extension was installed from. If you later reload the extension from a different folder, the ID changes, and you must run `install` again with the new ID.

### 12.5 Connect in the wallet

1. Unlock the browser wallet and check that the network in the top right corner is the one you want.
2. Click "Settings", find the "Signing helper" card, and click "Connect signing helper".
3. The first time, a "Helper password" box appears. Enter the helper password you set in 12.3 and click "Connect signing helper" again.
4. On success it shows "Connected (fingerprint …), 3 accounts added". The account list now shows "Helper account #0", "#1" and "#2", tagged "Helper".

Helper accounts are paired per network. After you switch to another network, connect once more on that network.

### 12.6 Everyday use

- Sending or signing with a helper account works exactly like a normal account. The confirmation window shows the transaction as usual while the helper pre-signs in the background. When "Signature ready" appears, click "Confirm" to send.
- **The helper locks itself when you close the browser** (the keys in memory are cleared). Before using it again, go to "Settings" → "Signing helper", connect again and enter the helper password.
- While the helper is locked, the confirmation window shows "Signing failed: Signing helper: wallet is locked", the "Confirm" button is disabled, and the transaction is not sent.

### 12.7 Troubleshooting

- **Clicking "Connect signing helper" says "Signing helper not found"**: check that the manifest files from 12.4 exist, that their `path` points to where the program actually is, and that the extension ID in `allowed_origins` matches the one shown at `chrome://extensions`. After any change, restart the browser completely.
- **It says "The signing helper has no wallet yet"**: do 12.3 first.
- **Firefox**: `install` also writes the Firefox manifest, but this path has not been tested. Firefox installed as a snap (the Ubuntu default) runs in a sandbox and may not be able to start the helper.
- **Change the recovery phrase**: delete `~/.config/pqwallet-host/vault.json` and do 12.3 again. Then remove the old helper accounts in the wallet and connect again.
- **Uninstall**: remove the helper accounts from the wallet's account list. Then delete the program, the `~/.config/pqwallet-host/` folder, and the three manifest files from 12.4. Before you delete anything, make sure the helper's recovery phrase is backed up.
