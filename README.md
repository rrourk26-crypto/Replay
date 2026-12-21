# Retro Chat Rooms 2.0 (desktop app)

A Yahoo-style chat room as a real Windows app. It hosts the chat on your computer (or joins someone else's), and people can join online from a browser or from the app. It has a TV button that opens Archive TV in a pop-up.

## New in V40 — searchable manual and a proper About

- **Help > Help Topics (F1)** opens a full **searchable manual** in its own pop-up window (`help.html`): 28 topics covering setup, hosting, accounts, chat, private messages, files, profiles, webcam/voice, TV, games, AI, moderation, backups, server options, themes, shortcuts and troubleshooting. Type to search every topic with highlighted matches; press `/` to focus the search; light/dark switch and Print / Save as PDF built in.
- Help also has **Keyboard Shortcuts** and **Troubleshooting** shortcuts, and the private-message window's Help menu opens the manual at the Instant Messages topic.
- **About Retro Chat Rooms** is now a proper dialog: version, how you are running it, server, theme, engine, **Open Manual** and **Copy System Info** buttons, and credits.
- Browsers get the same manual at `/help`.

## New in V39 — 4 GB files, Mark-all-read fix, Yahoo-style private messages

- **Send any file, any type, up to 4 GB** (was 10 MB). The Send File window now shows upload progress. Big files stay on the server longer so the download can finish (30 minutes minimum, about 1 minute more for every 20 MB). The server checks it has free disk space first. To change the limit, set `MAX_FILE_MB` (for example `MAX_FILE_MB=2048`). Files attached to profile posts keep their own 10 MB limit.
- **Messages > Mark everything as read** now clears the badge and the window title straight away, even for unread messages from guests (guest chats are not saved on the server, which is why the badge used to get stuck). It uses one request to the server instead of one per person.
- **Private messages look like the Yahoo Messenger IM window** in every theme: blue title bar, Conversation / Edit / View / Contact / Help menus, a toolbar (Webcam, Games, Screen, Send File, Photos, Profile), "Name: message" lines, their display picture on the right and yours below it, an emoticon row, a Send button and a "Ready to talk now" / "is typing a message…" status bar. Time stamps can be switched off in View. You can drag a file onto the window to send it. Code blocks with Copy buttons still work.
- **Fixed:** after closing a private-message window it could not be opened again, and new messages from that person were lost. It now reopens with the conversation history.

## New in V38 — themes, modern DMs, code Copy buttons

- **10 themes** (Settings > Theme): Classic Light and Dark (your current look, unchanged), Modern Light, Modern Dark (Midnight), ChatGPT Light and Dark, Windows 98, Windows XP, Yahoo Purple, Terminal. The sun/moon button flips between a light and dark pair. The TV and Games windows follow light or dark.
- **Default theme** (admins and owner): Moderation > Default Theme…. It is what new visitors load, and it updates live for anyone who has not picked their own. People who choose a theme in Settings keep theirs. "Server default" in Settings goes back to following it.
- **Private messages** are now a modern chat popup in every theme: avatar header, message bubbles, time stamps, and a **typing indicator** (dots) when the other person types, or while an AI is thinking.
- **Code blocks**: text inside triple backticks is shown as a code block with a **Copy** button at the bottom (works in the room and DMs, including AI answers). `inline code` is styled too. Long AI answers that get split keep their code blocks intact.

## New in V33 — AI connections and DuckDNS setup

(The Cloudflare "public link" option was removed; DuckDNS replaces it. The saved DuckDNS token now shows as "token saved" in Server settings; leave the box blank to keep it.)

**AI Connections…** (Moderation menu, for the owner, admins and moderators the owner allows with the new "Add and manage AI connections" permission). It is **off by default**: turn the switch on, then **+ Add an AI**.
- Works with any OpenAI-compatible API: LM Studio (`http://localhost:1234/v1`), Ollama (`http://localhost:11434/v1`), OpenAI (`https://api.openai.com/v1`), Gemini (`https://generativelanguage.googleapis.com/v1beta/openai`). **Load models** fills the model list; **Test connection** checks it.
- Each AI has its own name, picture, description (profile) and custom prompt. Only the person who added it (or an admin/owner) can edit or delete it.
- Pick the rooms it lives in (Lobby by default, or all rooms), and **Public** (everyone sees answers) or **Private** (only the asker sees the answer, marked "only you can see this").
- It answers when @mentioned or replied to (or to every message if you choose). People can also message it directly (Chat > AI Assistants…, or click it in the member list) and attach pictures and text files with Send File; the AI sees pictures if it supports vision. `<think>` blocks are removed from answers.
- The API key stays on the server and is never sent to browsers. Anyone allowed to add an AI can point the server at any web address, so only give that permission to people you trust.

**Saved servers** (desktop app): every chat server you sign in to (or enter as a guest) is remembered automatically. On the sign-in screen, the **Saved servers...** drop-down under the server line switches to any of them (and back to **Host on this computer**); the app restarts and, because each server keeps its own login, you are normally signed straight back in. **Chat > Server...** shows the same list with **Join** and **Remove** buttons. The list is stored in `saved-servers.json` in the app's data folder (address, chat name and screen name only, never passwords). The saved-server menus are part of the chat page, so they appear when the server you are joining runs this version.

**System tray:** closing the window hides the app to the system tray, so a host's chat stays up (default when hosting; when only joining, closing quits). Right-click the tray icon for Quit, "Start with Windows", and the update check. **Chat > Exit** always really quits. Only one copy of the app runs at a time; opening it again brings the running one back.

**Password rooms:** a room owner can set a password in the room's settings. People you invited, admins and the owner skip it. Changing the password sends everyone else back to the Lobby. Wrong guesses are rate limited, and locked rooms are not searchable by outsiders.

**Automatic updates (host):** raise `version` in `package.json`, then double-click `make-update.bat`. The first time it makes your signing key (`update-private.pem`: keep it ONLY on your computer, never put it in a zip) and asks for your chat's web address. It writes the signed update into the `updates` folder, which your chat server hands out. Give friends one fresh copy of the app once (it contains `update-public.pem` and `update-feed.json`); after that their apps download, verify the signature, and install updates themselves (they are asked to restart). Updates cannot add new npm packages; if `package.json` dependencies change, send a fresh copy.

**Free web address (DuckDNS)** in the desktop app: Chat > Server… > *Open DuckDNS sign-up*. Sign in there (DuckDNS needs you to sign in with Google/GitHub etc.). A bar at the bottom of that window can save the page as PDF, image or text, and **Use my domain + token in the chat app** copies your domain and token into the app (after you confirm). The app then keeps the name pointed at your computer (updates every 5 minutes). You can also type the name and token yourself. The token is stored only on this computer. Friends join with `http://yourname.duckdns.org:PORT` (forward the port on your router).

## New in V32 — board games that start solo and go online when someone joins

**Board Games…** (Chat menu) opens Chess, Checkers, Connect Four, Tic-Tac-Toe, Battleship or Memory. Every game starts as **you against the computer** (Easy / Medium / Hard). To play a person, press **Invite someone…** inside the window, or right-click a name → **Invite to a Game…**. You keep playing the computer until they accept; the moment they do, the same window becomes an **online two-player game** against them. If they decline or do not answer, you simply carry on solo.

- Online games send only moves; each side checks every move it receives, and a game that gets out of sync is stopped.
- Battleship: each player only ever sees their own fleet; shots are answered by the defending side. Memory: both players get the identical deck from a shared seed.
- Online you get Resign and Rematch (sides swap). Against the computer, New game swaps who starts (Chess lets you pick White, Black or random). Chess also has Undo and Hint against the computer.
- The Board Games code lives in `games.js`.

## New in V31 — "both have the game" mode (lowest delay)

Normally friends watch your game as a video stream, so every button press travels to you and the picture travels back. With this option, a friend who has the **identical game file** runs the game on their own computer: nothing is streamed, only button presses are exchanged, so the picture and sound are instant for them.

- **Host:** in the Games window, side panel → *Lowest delay* → tick "Friends who have the same game file can run it on their own computer". Choose how often to fix drift (3 s, 5 s, 10 s, 30 s or only at the start). The setting is remembered.
- **Friend (desktop app):** the invite now also offers **Join with my own copy**. A Games window opens, you choose your file, and the program checks it is exactly the same file (SHA-256) before connecting. The normal **Join** (no file needed) still works.
- **How it stays in step:** your game is the master. The friend's copy gets your game state at the start and again at the chosen interval (and when they press **Re-sync**), so small differences are corrected. You may see a tiny hitch at each re-sync. Consoles with very large game states (e.g. PlayStation) are synced only at the start and on Re-sync.
- Both people need the same BIOS files for consoles that use one. Friends using the browser, or without the file, keep using the stream.

## New in V30

- **Collapsible user list:** the ◀ button at the top of the members panel folds it into a thin strip (▶ brings it back). Your choice is remembered.
- **Screen share preview:** when you share your screen, the "You are sharing" window now shows a live preview of what is being sent, with a Hide/Show preview button. If you share your whole screen the preview repeats itself like a mirror; that is normal.

## New in V29 — everyday chat features

- **Replies, reactions, editing, deleting:** hover a message and click the ⋯ button (or right-click it). Reply quotes the message; React adds an emoji chip; Edit works on your own messages for one hour (press the Up arrow in an empty message box to edit your last one); Delete removes a message for everyone (your own, or any message if you are staff with that permission or you own the room).
- **Pictures and emoji picker:** the 😊 button opens a picker with categories and keyword search, plus a 🖼 tab to upload a picture or GIF (accounts only). You can also paste an image into the message box. There is no built-in GIF search, because that needs a third-party service key.
- **Pinned messages:** room owners and staff can pin up to 20 messages; they show in a bar at the top of the room.
- **Room settings** (My Rooms → Settings…): rules (shown when someone joins), private/invite-only, an invite list, and a background colour or picture.
- **Messages menu:** your conversations with unread counts. Private messages to people who are offline are stored and waiting when they sign in, and sync to every device.
- **Notification settings** (Edit menu): sounds, desktop alerts, Do Not Disturb, and muting individual rooms or people.
- **Search** (Ctrl+K): messages and people.

## Run it
- **Windows:** double-click `start-chat.bat`. The first run installs the app (a minute or two, needs internet and Node.js). After that it opens straight into the chat window.
- **Make a real .exe:** double-click `build-exe.bat`. The `dist` folder gets a portable `.exe` and an installer, and nothing else is needed to run them.
- **Server only, no window** (a VPS or an always-on PC): `start-server-only.bat`, or `npm install` then `node server.js`. People join in a browser or in the app.

## Hosting vs joining
- **First time you open the app** it asks whether to **host the chat on this computer** or **join a server** by address, and shows the addresses (this computer / your network) with Copy buttons to send to friends. Builds with a `join` address in `defaultServer.json` skip this question. Delete `app-settings.json` in the app's data folder to see it again.
- By default the app **hosts**: it starts the chat server on your computer. Anyone who can reach your address can join in a browser (`http://your-address:3000`) or in the app.
- **Closing the host's app stops the chat for everyone.** The app warns you if people are connected. For a chat that stays up, run `start-server-only.bat` on a PC that stays on.
- **Free web address:** Chat > Server… > "Open DuckDNS sign-up…" (see "New in V33"). Or forward the port on your router and share your IP.
- To **join** someone else's server in the app: Chat > Server… (or the Change link on the sign-in screen), choose "Join a chat server" and enter its address. The app restarts into it.
- To give friends an app already pointed at your server: edit `defaultServer.json` to `{ "mode": "join", "url": "https://your-address" }` before running `build-exe.bat`.
- Online hosting: forward the port on your router or use a tunnel service. Webcam and voice need https for people on a plain-http address in a **browser**. The app itself trusts the server address you join, so cameras and mics work there too.

## Look
- Discord-style theme, **light by default**. Switch with the sun/moon button in the title bar, View > Dark Mode, or Edit > Settings. Your choice is remembered, and the TV pop-up opens in the same theme (it also has its own button).

## Accounts and saved data
- The sign-in screen has **Sign in**, **Create account** and **Guest**. An account is a screen name and a password; **email is optional** and is never shown to anyone in the chat. "Keep me signed in" remembers you on that device.
- Everything is kept in one SQLite file, `chat.db`, next to `server.js` (the desktop app keeps it in its own data folder; the server prints the path when it starts). Back that file up to back up the chat.
- Saved: accounts (passwords are hashed with scrypt, never stored as text), your settings (theme, text size, colour...) which follow you to any device, the last 500 messages of every room (the last 50 are shown when you join a room), and private messages between two accounts (shown again when you reopen the IM window).
- Guests work as before. A guest cannot use a name that belongs to an account. Messages in rooms are saved for guests too.
- One connection per account: signing in somewhere else signs the old one out.
- Edit > My Account: change email, change password, delete the account (erases its messages and settings).
- **Forgot password:** there is no email sending, so the host resets it: `manage-users.bat reset name newpassword` (or `node manage-users.js reset name newpassword`). Other commands: `list`, `role name owner|admin|mod|user`, `delete name`, `clear-history [room]`. For the desktop app's database add `--data "<its data folder>"`.
- Server options (environment variables): `ALLOW_GUESTS=0` accounts only, `ALLOW_SIGNUP=0` no new sign-ups, `SAVE_HISTORY=0` do not store room messages, `HISTORY_KEEP=500` messages kept per room.
- Needs Node.js 22.5 or newer for the server-only mode (the desktop app has its own). Passwords travel as typed, so for a chat open to the internet put it behind https (Cloudflare Tunnel, etc.).

## Profiles
- Click a name or picture in the chat (or right-click a name > **View Profile**, or **Edit > My Profile**) to open a profile.
- Accounts can add a **profile picture** (cropped square and stripped of hidden camera data before upload) and optional basic info: about, location, pronouns, interests, website. Only what you fill in is shown. Your email is never shown.
- Each profile has a **feed**: post text, links, photos and files. A pasted link gets a preview card with a thumbnail (the server fetches it and keeps its own copy of the thumbnail, so viewers never contact the other site). Photos show as thumbnails you can click to enlarge; other files appear as download links.
- **Lock my profile** (Edit profile): other people only see your picture and name. The server withholds your info and posts, it does not just hide them. Admins and the owner can still see locked profiles, to moderate.
- Posts can be deleted by their owner or an admin. Deleting a post or an account also deletes its files.
- Files live in the `media` folder next to `chat.db`; `PROFILE_QUOTA_MB` (default 100) caps each account's pictures and attachments.
- Link previews only go to public websites. Addresses on private networks, localhost and cloud-metadata ranges are refused.

## Features
- **Menus:** Chat (browse rooms, save log, server, sign out/exit), Edit (copy, clear, text colour, Settings), View, Actions (status, IM, files, TV, webcam, voice, ignore, report), Help.
- **Toolbar:** Webcam, Voice, Send File, **TV**, Chat (browse rooms).
- **TV:** opens Archive TV in its own pop-up window (in a browser it opens as a pop-up tab at `/tv`). Click it again to bring it to the front.
- **IM / DM:** double-click a name, right-click a name, or select one and press IM.
- **Availability:** Available, Busy, Be Right Back, Away, On the Phone, Out to Lunch or a custom message. IMs get your status as an auto-reply. You go Away by yourself after 10 idle minutes.
- **Files:** to one person or the whole room, or drag a file onto the window. Max 10 MB, kept 30 minutes.
- **Webcam:** others select your name and press View Cam; you approve each viewer. **Voice:** up to 8 per room.
- **Edit > Settings > Server > Port** changes the port. Everyone connected is moved to the new port. It only appears when the page is opened from the same computer as the server.
- `/me waves` sends an action line.

## Sharing profiles and posts
- **↗ Share** on a profile (or on any post) sends a link to **this room** or as a **private message** to someone in the room. In chat the link shows as a small chip (👤 Name's profile / 📌 Name's post). Clicking it opens that profile here; for a post, the post is pinned at the top.
- Links look like `http://your-address/u/Name`. They open the app's own profile window for people using the same address as you. Someone using a different address (for example localhost vs your network address) sees a normal link.
- Only the owner of a profile can edit it. Everyone else can view it (unless it is locked).

## Roles
| Role | Can do |
|---|---|
| **Owner** | The main account. Everything below, plus makes and removes **admins**. Cannot be demoted or deleted. The first account created on a server is the owner (on an older database, the oldest account becomes the owner). |
| **Admin** | Everything except making admins: kick/ban, reports, make and remove **moderators**, delete any room or post, make unlimited rooms, see locked profiles. |
| **Moderator** | Kick, ban/unban, and view/resolve reports. Nothing else. |
| **Member** | Normal account. Can make **one** room. |
| **Guest** | Can chat. Cannot make rooms or have a profile. |

You can only act on people ranked below you. Staff get a **Moderation** menu (Reports, Bans, and for admins Members & Roles) and **Kick… / Ban…** on the right-click menu. Bans can be timed or permanent; banning an account blocks sign-in, banning a guest blocks their network address. Report Abuse now takes a reason and attaches the last few room messages.
- Change roles from the command line too: `manage-users.bat role name owner|admin|mod|user` (use this to hand over ownership).

## Member rooms
- Click **＋** next to the room list (or Chat > Create / Manage My Room) to make a room with a name and topic. Rooms show under **Member Rooms**. Owners can change the topic or delete their room; admins can delete any room (Chat > Browse Rooms, ✕). Deleting moves everyone inside to the Lobby.

## Rooms and moderation
- Edit the `CATEGORIES` list at the top of `server.js` for the built-in rooms. A room that reaches 25 people overflows into `Name:2`, `Name:3`...
- Optional: `ADMIN_KEY=yoursecret` still gives a temporary admin for the session (`/admin yoursecret`). `/kick screenname` works for staff.
- Reports, bans and rooms live in `chat.db`.
- Built in: screen-name rules, flood control, upload limits, 10 connections per IP, all text escaped, uploads served as downloads only, sign-in lockout after repeated wrong passwords.
- Room messages and account private messages are saved in `chat.db` (see above). Files you send are not kept past 30 minutes.

## Games (EmulatorJS, 2-4 players)

Click **Games** in the toolbar (desktop app). Choose a ROM file (or drag one in) and it starts in its own window.
Use the **Players** panel on the right to pick how many can play (1-4) and invite people from your chat room.

* Only the person running the game needs the ROM. Invited friends get a pop-up invite, click **Join**, and a window opens showing the live game with sound.
  Their keyboard / controller is sent back to you as Player 2, 3 or 4. (Guests can use the normal chat in a browser; only hosting needs the desktop app.)
* Keep the Games window open (it can be behind other windows, but not minimized) - it is the one running the game.
* Emulator cores are downloaded the first time you play each console (needs internet) and are then stored in the app's data folder (`ejs-cores`).
* **BIOS files:** in the Games window press **BIOS files…** before you start. It lists the consoles that use a BIOS (PlayStation, Saturn, Sega CD, GBA, DS, Atari 7800/Lynx, ColecoVision, 3DO, Neo Geo), what file names each looks for, and lets you add the file. They are stored in the app's data folder under `bios`, one folder per console, and used automatically. If a console needs several files, put them in one .zip. You must supply your own BIOS files from consoles you own; none are included.
* Guest keys: arrows, Z/X = B/A, A/S = Y/X, Q/W = shoulder buttons, Enter = Start, Shift = Select. Game controllers also work.
* Like the webcam feature, connections use a public STUN server; very strict networks may need a TURN server (edit `ICE` in `index.html` and `game.html`).

EmulatorJS (GPL-3.0) lives in `emulatorjs/`; its licence is in `emulatorjs/LICENSE`.

## New in V28 (moderation and backups)

- **Audit log** (Moderation > Audit Log): who kicked, muted, banned, announced, changed roles, permissions, chat controls or the login screen, made or restored a backup, with time stamps and a search box.
- **Chat controls** (slow mode, word filter, spam, auto-mute): slow mode seconds, a word list that blocks the message or replaces the word with stars, repeat/keyboard-mash detection, and automatic muting after a number of warnings. Staff are never limited. Mods can also **Mute...** someone from the right-click menu.
- **Moderator permissions:** admins choose exactly what moderators may do (kick, mute, ban, reports, announce to one room / all rooms, audit log, chat controls, ...). Defaults match how it worked before.
- **Report this message:** right-click a message > *Report this message...*. The report keeps that exact message and the lines around it (marked with an arrow).
- **Backup & Restore** (Moderation > Backup, admins; restore is owner only): downloads one `.tar.gz` of the database, settings, pictures and login look. Restoring stages the file and completes the next time the program starts; your old database is kept as `chat.db.before-restore`.

## New in V27 (login screen look)

Admins and the owner can use **Chat > Customize Login Screen...** to change what everyone sees behind the sign-in box:
- **Background:** default blue, a solid color, or a wallpaper picture (with a *Darken* slider so text stays readable).
- **Logo** (optional, resizable) and **headline / small text** with your choice of text color.
- A live preview, and *Reset to default*. Settings are stored on the server (config.json plus the two picture files next to it), so every visitor sees them, including browser visitors.

## New in V26 (game saves)

- **Fixed the root cause of lost saves/settings:** the game window used a random local port every launch, and browser storage is tied to that address, so everything was forgotten. It now uses a fixed port (47619), falling back to a random one only if it is taken.
- **Save / Load** in the host's side panel (slots 1-3, shows when each was saved), a safety auto-save every 2 minutes and on closing, and in-game (battery) saves written every 10 seconds. Each game keeps its own settings.
- **Players** get a slot picker plus 💾 Save and 📂 Load in the game's top bar. Saves are kept on the host's computer. The host can switch this off with *players can save / load*.

## New in V25 (game volume)

- **Host:** a *My volume* slider in the game window's side panel controls how loud the game is on your computer (EmulatorJS' own slider drives the same level). It is remembered. Your friends' volume is separate and isn't lowered by yours.
- **Players:** a volume slider next to the speaker button in the game's top bar, also remembered.

## New in V24 (lower game latency)

- Players' video now plays with a zero-delay jitter buffer, so frames show the instant they arrive.
- The host streams at up to 60 fps / 6 Mbps with high network priority for video and sound.
- Players see a live **ping badge** (round trip to the host) in the game's top bar: green under 60 ms, yellow under 130, red above.

## New in V23

- **Clear notifications** - a "Clear all notifications" button appears above the notification strip when there are several, and Chat/Edit > *Clear Notifications* empties it.
- **Reports (staff only)** - only admins and moderators ever see reports (the reporter just gets a thank-you). In Moderation > Reports: *Resolve all*, and for admins *Delete all resolved*.
- **Members list is now on the left**, chat on the right.
- **Chess:** "Play by Myself" removed; *Chess - Play with Someone...* remains.
- **Joined game windows** (browser) are now floating windows: drag by the title bar, resize from the bottom-right corner. Phones keep the full-screen view.
- **Webcams have sound by default.** Viewers hear the camera owner's microphone; the owner can tick *Mute cam sound* in the My Webcam window. If there is no microphone the camera starts picture-only.
- **Profile banner editor** - after choosing a picture you can drag it into position and zoom before it is saved (4:1 crop). *Move / crop* re-adjusts your current banner.
- **Right-click Cut / Copy / Paste / Select All** in the desktop app (browsers already have it).

## New in V22
- **Friend requests:** right-click someone (user list or chat) > *Add Friend*. They get a notification with **Add / Delete / Block**; requests wait for them if they are offline. *Block* and *Unblock* are in the same right-click menu and in Edit > *Friends & Blocked…*. Blocking is saved on the account: blocked people can't send you requests or IMs and you don't see their chat. Guests (no account) can't friend; their *Block* works like *Ignore* for the session.
- **Activity icons:** a small 📺 (watching Archive TV, with the show) or 🎮 (hosting / playing / watching a game, with the title) next to names in the user list and chat. Hover for details; tap on phones.
- **Watch Game:** right-click someone who is hosting a game > *Watch Game* (or Actions > *Watch Game…*, or tap their 🎮). Spectators get picture and sound only, from a browser or phone, and don't use a player slot. The host can turn watching off in the Games window ("let people watch"; up to 10 watchers).
- **Platform checks:** controls that can't work are hidden or disabled with a reason: no Share Screen on phones, camera / mic / screen need https or localhost, hosting games and pop-up windows are app-only (browsers get *Watch Game* in that spot).
- **Server screen:** Chat > *Server…* now holds the port, the chat name, the addresses to share (with Copy) and the public link. The same port and name fields are on the first-run screen. (A browser opened on the server computer gets *Server…* too.)
- **Chat name:** set a custom name in *Server…*; it shows in the title bar, window title, login box and About. Empty = default.
- **Screen sharing:** in a browser you choose *Entire screen / Application window / Browser tab* first (the browser's own picker opens on that choice; tab sharing can include sound). The desktop app keeps its screen/window picker; Electron cannot capture a single tab of another browser, so for that, open the chat in your browser.
- **Announcements:** Moderation > *Send Announcement…*. Mods and above can announce to one room; admins and above to *all rooms*. Users see a highlighted "ADMIN / MODERATOR ANNOUNCEMENT" line plus a notice. Set `ANNOUNCE_ALL_MIN` to 2 in server.js to let mods reach all rooms.
