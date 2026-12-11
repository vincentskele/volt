# Volt

Volt is an open source Discord bot and Web Dashboard designed by RoboDAO for RoboDAO to provide a fun and interactive Discord Volt system paired with a basic UI.

## Features
- **Volt System**: Manage and transfer Volts with commands like volts and give.
- **Shop System**: Buy, sell, and redeem items.
- **Jobs**: Assign jobs to Solarians for Volts.
- **Member progression**: Permanent XP, levels, Solarian milestone titles, activity streaks, and consistency rewards.
- **Web UI**: Dynamic dashboard page including leaderboard, adminlist, shop, job list, giveaway list, and daily task page. User instructions are also described in the dashboard.

## Prerequisites
Ensure your environment meets the following requirements before setting up PizzaBot:

- **Node.js**: Version 16.x or higher.
  - [Download and install Node.js](https://nodejs.org/)
- **npm**: Comes with Node.js; ensures you can install dependencies.
- **SQLite**: Required for database functionality.
  - Install SQLite via your package manager (e.g., `apt`, `brew`, or `choco`).
  - [SQLite installation guide](https://www.sqlite.org/download.html)

## Installation
Follow these steps to set up PizzaBot on your server:

1. Clone the repository:
   ```bash
   git clone https://github.com/vincentskele/pizzabot && cd pizzabot
   ```

2. Copy the example environment file and configure it:
   ```bash
   cp .env.example .env
   nano .env
   ```
   Add custom variables to `.env` file:


3. Install the required dependencies:
   ```bash
   npm install && npm init -y && npm install dotenv
   ``` 
   
4. Start the bot:
   ```bash
   node bot.js
   ```

## Commands Overview

### Point system
- **`volts`**: Check Volt balances.
- **`drain @username`**: Attempt to drain another Solarian's Volts.
- **`give @username <amount>`**: Transfer Volts to another Solarian.
- **`leaderboard`**: Shows top 10 total balances.
- **`level [@member]`**: Shows level, title, lifetime XP, and consistency progress.

### Shop & Inventory
- **`shop`**: View items available for sale.
- **`buy <item>`**: Purchase an item.
- **`inventory`**: Check your or another Solarians's inventory.


### Jobs and Giveaway
- **`tasklist`**: View all jobs (with task selection).
- **`work`**: Assign yourself a random task.
- **`giveaway`**: View the list of giveaways and see which ones youre entered in.
- **`quit`**: Abandon your assigned task. 

### Admin Commands
- **`give-item @Solarian <item>`**: Send an item to another Solarian.
- **`redeem <item>`**: Redeem an item from your inventory.
- **`add-task <desc>`**: Create a task.
- **`add-item <price> <name> - <desc>`**: Add an item.
- **`complete-job @username <jobID> <point amount>`**: Mark a job as complete.
- **`remove-item <name>`**: Remove an item (Admin).

## License
This project is open-source and available under the MIT License.

## Contribution
Feel free to contribute to Volt! Submit pull requests or create issues for any bugs or feature suggestions.

---
Happy botting!

## XP configuration and historical backfill

XP rewards and limits use the `XP_*` settings documented in `.env.example`. Defaults match the live progression rules; `XP_GENERIC_VOLT_SOURCES` is an explicit allowlist and defaults to `community_reward`. Sources that represent transfers, deposits, withdrawals, administration, giveaways, raffles, games, purchases, or unknown rewards are not eligible.

The additive SQLite migration runs at application startup. Run the historical backfill separately. It scans from the oldest verifiable records up to the first recorded live XP, or up to the current time if the ledger is empty. Use the dry-run report's cutoff when applying so both runs cover the same records. The first apply saves that cutoff for future retries.

```bash
npm run xp:backfill
npm run xp:backfill -- --apply --cutoff <cutoff-from-dry-run>
```

Set `VOLT_DB_PATH` to target a non-default database. Back up the database before applying a production backfill. Repeating the same apply is safe: source-compatible idempotency keys prevent duplicate XP.

## Announcement and reaction channels

Use comma-separated Discord channel IDs for announcements and reaction rewards. The admin dashboard resolves these IDs to channel names.

```env
ANNOUNCEMENT_CHANNEL_IDS=111111111111111111,222222222222222222
ANNOUNCEMENT_DEFAULT_CHANNEL_ID=111111111111111111
REACTION_REWARD_CHANNELS=111111111111111111,333333333333333333
```

The legacy singular `ANNOUNCEMENT_CHANNEL_ID` and `REACTION_REWARD_CHANNEL` settings remain supported. If no announcement channel is set, announcement destinations fall back to the configured reaction reward channels.

## Volt Bomb

Volt Bomb rewards the member whose eligible Discord message lands on a hidden random target. It persists the active sequence in SQLite across restarts and chooses a new inclusive target after each payout. The reward amount and both message limits must be positive integers.

Set `VOLT_BOMB_CATEGORY_ID` to count eligible messages across all channels in that Discord category, including their threads and forum posts. Leave it blank to use `MESSAGE_REWARD_CHANNELS`. The category setting applies only to Volt Bomb.

```env
VOLT_BOMB_AMOUNT=100
VOLT_BOMB_MIN_MESSAGES=50
VOLT_BOMB_MAX_MESSAGES=100
VOLT_BOMB_CATEGORY_ID=
```

## Volt member welcome

Enable the **Server Members Intent** for the bot in the Discord Developer Portal. Set `WELCOME_ROLE_IDS` to the role IDs that identify Volt members (or use the existing `ALLOWED_ROLES`). Set `WELCOME_CHANNEL_ID` to the welcome channel, or configure a server system channel. The bundled welcome animation is attached automatically; `WELCOME_IMAGE_PATH` can override it.

The bot greets a member once when they first receive a Volt role, whether they join with the role or receive it later. It records the first recognized date and the date they leave or lose all Volt roles in SQLite. When they regain a Volt role, it tags them with a welcome back message and both dates. Existing membership before this feature is enabled cannot be dated retroactively.

The heading and animation are sent first, followed by an introduction with the member's matching title giveaway channels, the Food Party giveaway channel, a Solarians World link without a preview embed, and a short explanation of Volts and monthly Solarian raffles. The nine title giveaway channels use their existing role-specific environment variables. `FOOD_PARTY_GIVEAWAY_CHANNEL_ID` can override the default Food Party channel ID.

