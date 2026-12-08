  document.addEventListener('DOMContentLoaded', () => {
  const sections = document.querySelectorAll('.content');
  const SERVER_ID = '1014872741846974514'; // Hardcoded Discord server ID
  const SECTION_HASHES = {
    landingPage: 'home',
    giveawayList: 'giveaways',
    rafflesSection: 'raffles',
    shop: 'shop',
    dailyTasksPage: 'auto-quests',
    jobList: 'quests',
    xQuestsSection: 'x-quests',
    robotOilSection: 'robot-oil',
    leaderboard: 'leaderboard',
    adminList: 'admin-list',
    consoleSection: 'logs',
    inventorySection: 'inventory',
    mapSection: 'map',
    userProfileSection: 'profile',
    chatSection: 'chat',
    adminPage: 'admin',
    myStatsSection: 'my-stats',
  };
  const ADMIN_PANEL_HASHES = {
    adminSubmissionsPanel: 'quest-submissions',
    adminXSubmissionsPanel: 'x-quest-submissions',
    adminUserPanel: 'users',
    adminTitleGiveawaysPanel: 'title-giveaways',
    adminGiveawaysPanel: 'giveaways',
    adminRafflesPanel: 'raffles',
    adminJoblistPanel: 'quest-list',
    adminShopItemsPanel: 'shop-items',
    adminUnclaimedItemsPanel: 'unclaimed-items',
    adminRedemptionsPanel: 'item-redemptions',
    adminCallAttendancePanel: 'call-attendance',
    adminAnalyticsPanel: 'analytics',
    adminReviewsPanel: 'reviews',
    adminChatReportsPanel: 'dm-reports',
  };
  const HASH_TO_SECTION = Object.fromEntries(
    Object.entries(SECTION_HASHES).map(([sectionId, hashName]) => [hashName, sectionId])
  );
  const HASH_TO_ADMIN_PANEL = Object.fromEntries(
    Object.entries(ADMIN_PANEL_HASHES).map(([panelId, hashName]) => [hashName, panelId])
  );
  const ADMIN_ROUTE_SECTION = 'adminPage';
  const DEFAULT_ADMIN_PANEL = 'adminSubmissionsPanel';
  const AUTH_REQUIRED_SECTIONS = new Set(['userProfileSection', 'inventorySection', 'mapSection', 'myStatsSection', 'chatSection']);
  let cachedAdminStatus = null;
  let adminStatusPromise = null;
  let analyticsSourceChart = null;
  let currentReviewType = 'weekly';
  let currentReviewPeriod = null;
  let currentReviewScheduledAt = null;
  let currentReviewDefaultScheduledAt = null;
  let currentReviewDefaultPeriod = null;
  let currentReviewDrafts = [];
  let currentReviewQueue = [];
  let currentReviewChannels = [];
  let currentReviewChannelId = null;
  let editingReviewQueueId = null;
  let reviewChartRequest = null;

  function getAuthToken() {
    return localStorage.getItem('token') || '';
  }

  function isLoggedIn() {
    return Boolean(getAuthToken());
  }

  function getAuthHeaders(extraHeaders = {}) {
    const token = getAuthToken();
    return token
      ? { ...extraHeaders, Authorization: `Bearer ${token}` }
      : { ...extraHeaders };
  }

  function routeToPathname(sectionId, routePath = null) {
    if (sectionId === 'userProfileSection' && routePath) {
      if (routePath.startsWith('username/')) {
        return `/${routePath.slice('username/'.length)}`;
      }
      return `/${routePath}`;
    }
    if (sectionId === 'inventorySection') {
      if (!routePath) return '/inventory';
      if (routePath.startsWith('username/')) {
        return `/inventory/${routePath.slice('username/'.length)}`;
      }
      return `/inventory/${routePath}`;
    }
    return '/';
  }

  function normalizeProfileRouteParts(routeParts) {
    const cleanParts = (routeParts || []).filter(Boolean);
    if (!cleanParts.length) return [];
    if (['wallet', 'twitter', 'username'].includes(cleanParts[0])) {
      return cleanParts;
    }
    if (cleanParts.length === 1 && /^\d{15,25}$/.test(cleanParts[0])) {
      return cleanParts;
    }
    return ['username', ...cleanParts];
  }

  function buildUsernameRoutePath(username, fallbackUserId = null) {
    const normalizedUsername = String(username || '').trim();
    if (normalizedUsername) {
      return `username/${encodeURIComponent(normalizedUsername)}`;
    }

    const normalizedUserId = String(fallbackUserId || '').trim();
    return normalizedUserId ? encodeURIComponent(normalizedUserId) : null;
  }

  function getPathRouteState() {
    const pathParts = window.location.pathname
      .split('/')
      .map((part) => part.trim())
      .filter(Boolean);

    if (!pathParts.length) return null;
    if (pathParts[0] === 'inventory') {
      return {
        sectionId: 'inventorySection',
        routeParts: normalizeProfileRouteParts(pathParts.slice(1)),
      };
    }

    return {
      sectionId: 'userProfileSection',
      routeParts: normalizeProfileRouteParts(pathParts),
    };
  }

  function setSectionHash(sectionId, adminPanelId = null, profileRoutePath = null) {
    if (sectionId === 'landingPage') {
      if (window.location.pathname !== '/' || window.location.hash) {
        window.history.replaceState(null, '', `/${window.location.search}`);
      }
      return;
    }

    if (sectionId === 'userProfileSection' || sectionId === 'inventorySection') {
      const nextPath = routeToPathname(sectionId, profileRoutePath);
      const nextUrl = `${nextPath}${window.location.search}`;
      if (window.location.pathname !== nextPath || window.location.hash) {
        window.history.replaceState(null, '', nextUrl);
      }
      return;
    }

    const routeName = SECTION_HASHES[sectionId] || SECTION_HASHES.landingPage;
    let nextHash = `#${routeName}`;
    if (sectionId === ADMIN_ROUTE_SECTION && adminPanelId && ADMIN_PANEL_HASHES[adminPanelId]) {
      nextHash = `#${routeName}/${ADMIN_PANEL_HASHES[adminPanelId]}`;
    } else if (sectionId === 'userProfileSection' && profileRoutePath) {
      nextHash = `#${routeName}/${profileRoutePath}`;
    }
    const nextUrl = `/${window.location.search}${nextHash}`;
    if (window.location.pathname !== '/' || window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextUrl);
    }
  }

  function hideAdminPanels() {
    document.querySelectorAll('.admin-panel').forEach((panel) => {
      panel.style.display = 'none';
    });
    document.querySelectorAll('.admin-toggle').forEach((button) => {
      button.style.display = 'inline-block';
    });
  }

  function getActiveAdminPanelId() {
    return Array.from(document.querySelectorAll('.admin-panel'))
      .find((panel) => panel.style.display === 'block')?.id || DEFAULT_ADMIN_PANEL;
  }

  // Show one section, hide all others
  function showSection(sectionId, options = {}) {
    let safeSectionId = document.getElementById(sectionId) ? sectionId : 'landingPage';
    if (AUTH_REQUIRED_SECTIONS.has(safeSectionId) && !isLoggedIn()) {
      safeSectionId = 'landingPage';
    }
    if (safeSectionId !== 'mapSection' && isMemberMapFullscreenActive()) {
      exitMemberMapFullscreen();
    }
    sections.forEach((section) => {
      section.style.display = 'none';
    });
    const sectionToShow = document.getElementById(safeSectionId);
    if (sectionToShow) {
      sectionToShow.style.display = 'block';
    }
    if (safeSectionId !== ADMIN_ROUTE_SECTION) {
      hideAdminPanels();
    }
    if (options.updateHash !== false) {
      const activeAdminPanel = safeSectionId === ADMIN_ROUTE_SECTION
        ? options.adminPanelId || getActiveAdminPanelId()
        : null;
      const profileRoutePath = safeSectionId === 'userProfileSection'
        ? options.profileRoutePath ||
          currentProfileRoutePath ||
          encodeURIComponent(options.profileUserId || currentProfileUserId || localStorage.getItem('discordUserID') || '')
        : safeSectionId === 'inventorySection'
          ? options.inventoryRoutePath || currentInventoryRoutePath || ''
        : null;
      setSectionHash(safeSectionId, activeAdminPanel, profileRoutePath);
    }
  }

  async function checkCurrentUserIsAdmin() {
    const token = localStorage.getItem('token');
    if (!token) {
      cachedAdminStatus = false;
      return false;
    }
    if (cachedAdminStatus !== null) return cachedAdminStatus;
    if (!adminStatusPromise) {
      adminStatusPromise = fetch('/api/admin/check', {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((response) => response.ok ? response.json() : { isAdmin: false })
        .then((data) => Boolean(data?.isAdmin))
        .catch((error) => {
          console.error('❌ Failed to check admin status:', error);
          return false;
        })
        .finally(() => {
          adminStatusPromise = null;
        });
    }
    cachedAdminStatus = await adminStatusPromise;
    return cachedAdminStatus;
  }

  function loadAdminPanelData(targetId) {
    if (targetId === 'adminSubmissionsPanel') loadAdminPage();
    if (targetId === 'adminXSubmissionsPanel') loadAdminXSubmissions();
    if (targetId === 'adminUserPanel') loadAdminUsers();
    if (targetId === 'adminTitleGiveawaysPanel') loadAdminTitleGiveaways();
    if (targetId === 'adminGiveawaysPanel') loadAdminGiveaways();
    if (targetId === 'adminRafflesPanel') loadAdminRaffles();
    if (targetId === 'adminJoblistPanel') loadAdminJoblist();
    if (targetId === 'adminRedemptionsPanel') loadAdminRedemptions();
    if (targetId === 'adminShopItemsPanel') loadAdminShopItems();
    if (targetId === 'adminUnclaimedItemsPanel') loadAdminUnclaimedItems();
    if (targetId === 'adminCallAttendancePanel') loadAdminCallAttendance();
    if (targetId === 'adminAnalyticsPanel') loadAdminAnalytics();
    if (targetId === 'adminReviewsPanel') initializeAdminReviews();
    if (targetId === 'adminChatReportsPanel') loadAdminChatReports();
  }

  async function openAdminSection(targetPanelId = DEFAULT_ADMIN_PANEL, options = {}) {
    const isAdmin = await checkCurrentUserIsAdmin();
    if (!isAdmin) {
      showSection('landingPage');
      return false;
    }

    const panelId = document.getElementById(targetPanelId) ? targetPanelId : DEFAULT_ADMIN_PANEL;
    showSection(ADMIN_ROUTE_SECTION, { updateHash: false });
    hideAdminPanels();

    const panel = document.getElementById(panelId);
    const toggleButton = document.querySelector(`.admin-toggle[data-target="${panelId}"]`);
    if (panel) panel.style.display = 'block';
    if (toggleButton) toggleButton.style.display = 'none';
    loadAdminPanelData(panelId);

    if (options.updateHash !== false) {
      setSectionHash(ADMIN_ROUTE_SECTION, panelId);
    }
    return true;
  }

  // Format data depending on the endpoint type
  function getFormatter(type) {
    const formatters = {
      leaderboard: (item) =>
        `User: ${item.userTag} | Volts: ${item.totalBalance}`,
      admins: (item) => `Admin: ${item.userTag}`,
      shop: (item) =>
        `[${item.id}] ${item.name} - ${item.price} | Qty: ${item.quantity ?? 'N/A'} | Desc: ${item.description ?? ''}`,
      jobs: (job) => `[${job.jobID}] ${job.description}`,
      giveaways: (item) =>
        `Giveaway #${item.id} — Prize: "${item.prize}" — Ends: ${item.end_time ? new Date(item.end_time).toLocaleString() : 'N/A'}`,
    };
    return formatters[type] || ((obj) => JSON.stringify(obj));
  }

  // Generic fetch function
  async function fetchData(url, targetElement, type) {
    if (!targetElement) {
      console.error(`Target element is null for URL: ${url}`);
      return;
    }
    try {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch from ${url}: ${response.statusText}`);
      }
      const data = await response.json();
      if (!Array.isArray(data) || data.length === 0) {
        targetElement.innerHTML = '<li>No data available.</li>';
        return;
      }
      const formatter = getFormatter(type);
      targetElement.innerHTML = data.map((item) => `<li>${formatter(item)}</li>`).join('');
    } catch (error) {
      console.error(`Error fetching data from ${url}:`, error);
      targetElement.innerHTML = '<li>Error loading data.</li>';
    }
  }

// ------------------------------
// Leaderboard Section (Clickable to view user's inventory)
// ------------------------------
const showLeaderboardButton = document.getElementById('showLeaderboardButton');
async function loadLeaderboard() {
  const leaderboardList = document.getElementById('leaderboardList');
  const mode = document.getElementById('leaderboardMode')?.value || 'volts';
  if (!leaderboardList) return;
  leaderboardList.innerHTML = '<li>Loading leaderboard…</li>';
  try {
    const response = await fetch(`/api/leaderboard?mode=${encodeURIComponent(mode)}&limit=25`);
    if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
    const leaderboard = await response.json();
    leaderboardList.innerHTML = '';
    leaderboard.forEach((entry, index) => {
      const item = document.createElement('div');
      item.className = 'leaderboard-item';
      item.style.cursor = 'pointer';
      item.addEventListener('click', () => {
        fetchUserHoldingsFor(entry.userID);
        if (typeof showSection === 'function') showSection('userProfileSection', { profileUserId: entry.userID });
      });
      const details = mode === 'volts'
        ? `${entry.totalBalance} Volts`
        : `${formatAnalyticsNumber(entry.rankedXP)} XP · Level ${entry.level} · ${escapeHtml(entry.title)}`;
      item.innerHTML = `
        <span class="rank">${index + 1}. </span>
        <span class="user-tag">${escapeHtml(entry.userTag || entry.username || entry.userID)}</span>
        <span class="details">${details}</span>
      `;
      leaderboardList.appendChild(item);
    });
    if (!leaderboard.length) leaderboardList.innerHTML = '<li>No progression data is available yet.</li>';
  } catch (error) {
    console.error('Error fetching leaderboard:', error);
    leaderboardList.textContent = 'Failed to load leaderboard.';
  }
}

if (showLeaderboardButton) {
  showLeaderboardButton.addEventListener('click', () => {
    void loadLeaderboard();
    showSection('leaderboard');
  });
}
document.getElementById('leaderboardMode')?.addEventListener('change', () => void loadLeaderboard());

/**
 * Fetches and displays the inventory for the given user.
 * Assumes there is an API endpoint at `/api/public-inventory/<userID>` that returns an array of items.
 * @param {string} userID - The ID of the user whose inventory should be shown.
 */
async function fetchUserInventory(userID, routePath = null) {
  try {
    const localUserId = localStorage.getItem('discordUserID');
    currentInventoryRoutePath = routePath || (userID ? encodeURIComponent(userID) : null);
    currentProfileUserId = userID || null;
    if (routePath) currentProfileRoutePath = routePath;
    const nameLabel = currentProfileUsername || userID;
    if (userID && localUserId && userID !== localUserId) {
      setInventoryHeader(nameLabel, true, userID);
    } else {
      const selfName = localStorage.getItem('username');
      setInventoryHeader(selfName, false, localUserId);
    }

    const response = await fetch(`/api/public-inventory/${userID}`, {
      headers: getAuthHeaders(),
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch inventory for user ${userID}`);
    }
    const data = await response.json();
    const inventoryItems = document.getElementById('inventoryItems');
    inventoryItems.innerHTML = '';

    if (!data.length) {
      inventoryItems.innerHTML = `<p class="no-items text-body">No items in this user's inventory.</p>`;
    } else {
      data.forEach((item) => {
        const itemContainer = document.createElement('div');
        itemContainer.className = 'inventory-item raffle-item bg-content border border-accent rounded-lg p-3 my-2 shadow-md text-primary';

        itemContainer.innerHTML = `
          <h3 class="font-bold text-highlight uppercase tracking-wide text-center">${item.name} (Qty: ${item.quantity})</h3>
          <p class="text-body text-primary">${item.description}</p>
        `;

        inventoryItems.appendChild(itemContainer);
      });
    }
    showSection('inventorySection', { inventoryRoutePath: currentInventoryRoutePath });
  } catch (error) {
    console.error('Error fetching user inventory:', error);
    alert('Failed to load user inventory.');
  }
}

async function fetchUserInventoryByProfileRoute(routePath) {
  const cleanRoutePath = String(routePath || '').trim();
  if (!cleanRoutePath) {
    fetchInventory();
    showSection('inventorySection', { inventoryRoutePath: '' });
    return;
  }

  if (!cleanRoutePath.includes('/')) {
    if (/^\d{15,25}$/.test(cleanRoutePath)) {
      fetchUserInventory(cleanRoutePath, encodeURIComponent(cleanRoutePath));
      return;
    }
    fetchUserInventoryByUsername(cleanRoutePath);
    return;
  }

  const [routeType, ...routeTail] = cleanRoutePath.split('/');
  const routeValue = decodeURIComponent(routeTail.join('/'));

  if (routeType === 'wallet' && routeValue) {
    fetchUserInventoryByWallet(routeValue);
  } else if (routeType === 'twitter' && routeValue) {
    fetchUserInventoryByTwitter(routeValue);
  } else if (routeType === 'username' && routeValue) {
    fetchUserInventoryByUsername(routeValue);
  } else if (routeType) {
    fetchUserInventory(decodeURIComponent(cleanRoutePath), cleanRoutePath);
  } else {
    fetchInventory();
    showSection('inventorySection', { inventoryRoutePath: '' });
  }
}

async function fetchUserInventoryByHolderRoute(fetchUrl, routePath, fallbackLabel) {
  try {
    const holderRes = await fetch(fetchUrl, {
      headers: getAuthHeaders(),
    });
    if (!holderRes.ok) throw new Error(`Failed to fetch holder route: ${fetchUrl}`);
    const holder = await holderRes.json();
    if (!holder?.discordId) {
      showSection('inventorySection', { inventoryRoutePath: routePath });
      const inventoryItems = document.getElementById('inventoryItems');
      if (inventoryItems) {
        inventoryItems.innerHTML = `<p class="no-items text-body">No inventory found for ${escapeHtml(fallbackLabel)}.</p>`;
      }
      return;
    }
    currentProfileUsername = holder.username || fallbackLabel || holder.twitterHandle || holder.walletAddress || holder.discordId;
    fetchUserInventory(String(holder.discordId), routePath);
  } catch (error) {
    console.error('Error fetching user inventory by route:', error);
    alert('Failed to load user inventory.');
  }
}

async function fetchUserInventoryByUsername(username) {
  const normalizedUsername = String(username || '').trim();
  if (!normalizedUsername) return;
  return fetchUserInventoryByHolderRoute(
    `/api/holder/username/${encodeURIComponent(normalizedUsername)}`,
    `username/${encodeURIComponent(normalizedUsername)}`,
    normalizedUsername
  );
}

async function fetchUserInventoryByWallet(walletAddress) {
  const normalizedWallet = String(walletAddress || '').trim();
  if (!normalizedWallet) return;
  return fetchUserInventoryByHolderRoute(
    `/api/holder/wallet/${encodeURIComponent(normalizedWallet)}`,
    `wallet/${encodeURIComponent(normalizedWallet)}`,
    normalizedWallet
  );
}

async function fetchUserInventoryByTwitter(twitterHandle) {
  const normalizedHandle = String(twitterHandle || '').trim().replace(/^@+/, '');
  if (!normalizedHandle) return;
  return fetchUserInventoryByHolderRoute(
    `/api/holder/twitter/${encodeURIComponent(normalizedHandle)}`,
    `twitter/${encodeURIComponent(normalizedHandle)}`,
    `@${normalizedHandle}`
  );
}


  // ------------------------------
  // Admin List Section
  // ------------------------------
  const showAdminListButton = document.getElementById('showAdminListButton');
  if (showAdminListButton) {
    showAdminListButton.addEventListener('click', () => {
      const adminListContent = document.getElementById('adminListContent');
      fetch('/api/admins')
        .then((response) => response.json())
        .then((admins) => {
          adminListContent.innerHTML = '';
          admins.forEach((admin) => {
            const adminLink = document.createElement('a');
            adminLink.href = `https://discord.com/users/${admin.userID}`;
            adminLink.target = '_blank';
            adminLink.textContent = admin.userTag;
            const listItem = document.createElement('div');
            listItem.className = 'admin-item';
            listItem.innerHTML = `<span>Admin:</span> `;
            listItem.appendChild(adminLink);
            adminListContent.appendChild(listItem);
          });
        })
        .catch((error) => {
          console.error('Error fetching admin list:', error);
          adminListContent.textContent = 'Failed to load admin list.';
        });
      showSection('adminList');
    });
  }

// ==================
  // SHOP SECTION - BUY ITEMS (With Modal)
function formatShopPrice(item, quantity = 1) {
  const total = Number(item?.price || 0) * quantity;
  return item?.price_item_name ? `${total} × ${item.price_item_name}` : `⚡${total}`;
}

const showShopButton = document.getElementById('showShopButton');
if (showShopButton) {
  showShopButton.addEventListener('click', async () => {
    let shopItems = document.getElementById('shopItems');
    if (!shopItems) {
      shopItems = document.createElement('div');
      shopItems.id = 'shopItems';
      shopItems.className = 'shop-list';
      document.body.appendChild(shopItems);
    }
    try {
      const response = await fetch('/api/shop');
      const data = await response.json();
      shopItems.innerHTML = ''; // Clear existing content

      data.forEach((item) => {
        const itemContainer = document.createElement('div');
        itemContainer.className = 'shop-item';
        itemContainer.style.cursor = 'pointer';

        const detailsSpan = document.createElement('span');
        detailsSpan.innerHTML = `<strong>${item.name}</strong> - ${formatShopPrice(item)} | Qty: ${item.quantity}`;
        itemContainer.appendChild(detailsSpan);

        const descriptionSpan = document.createElement('p');
        descriptionSpan.innerHTML = item.description.replace(
          /\[([^\]]+)\]\(([^)]+)\)/g,
          '<a href="$2" target="_blank" class="link">$1</a>'
        );
        itemContainer.appendChild(descriptionSpan);

        // Buy event listener - triggers modal
        itemContainer.addEventListener('click', () => {
          showPurchaseModal(item);
        });

        shopItems.appendChild(itemContainer);
      });

      showSection('shop');
    } catch (error) {
      console.error('Error fetching shop data:', error);
    }
  });
}

/**
 * Show purchase confirmation modal.
 * @param {Object} item - The item being purchased.
 */
function showPurchaseModal(item) {
  const existingModal = document.getElementById('purchaseModal');
  if (existingModal) existingModal.remove(); // Remove existing modal if any

  // Create modal overlay
  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';
  modalOverlay.id = 'purchaseModal';

  // Create modal box
  const modalBox = document.createElement('div');
  modalBox.className = 'modal-box';

  // Modal content
  modalBox.innerHTML = `
    <h3>Confirm Purchase</h3>
    <p>How many <strong>${item.name}</strong> would you like to buy?</p>
    <p>Price per item: <strong>${formatShopPrice(item)}</strong></p>
    <label for="shopPurchaseQuantity">Quantity</label>
    <input
      type="number"
      id="shopPurchaseQuantity"
      min="1"
      max="${item.quantity}"
      step="1"
      value="1"
      style="margin: 10px 0; width: 100%; padding: 6px;"
    />
    <p id="shopPurchaseTotal">Total: <strong>${formatShopPrice(item)}</strong></p>
    <div class="modal-buttons">
      <button class="confirm-button" id="confirmPurchase">Confirm</button>
      <button class="cancel-button" id="cancelPurchase">Cancel</button>
    </div>
  `;

  // Append modal to overlay
  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  const quantityInput = document.getElementById('shopPurchaseQuantity');
  const totalDisplay = document.getElementById('shopPurchaseTotal');
  const confirmButton = document.getElementById('confirmPurchase');

  const updateTotal = () => {
    const quantity = Number(quantityInput.value);
    const isValid = Number.isInteger(quantity) && quantity >= 1 && quantity <= item.quantity;
    totalDisplay.innerHTML = isValid
      ? `Total: <strong>${formatShopPrice(item, quantity)}</strong>`
      : `Enter a whole number from 1 to ${item.quantity}.`;
    confirmButton.disabled = !isValid;
  };

  quantityInput.addEventListener('input', updateTotal);

  // Add event listeners for buttons
  confirmButton.addEventListener('click', () => {
    const quantity = Number(quantityInput.value);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > item.quantity) return;
    buyItem(item.name, quantity);
    closeModal();
  });

  document.getElementById('cancelPurchase').addEventListener('click', closeModal);
}

/**
 * Closes the purchase modal.
 */
function closeModal() {
  const modal = document.getElementById('purchaseModal');
  if (modal) modal.remove();
}

/**
 * Send buy request to the server.
 * @param {string} itemName - Name of the item to purchase.
 * @param {number} quantity - Number of items to purchase.
 */
async function buyItem(itemName, quantity = 1) {
  const token = localStorage.getItem('token');
  if (!token) {
    alert('You must be logged in to buy items.');
    return;
  }

  try {
    const response = await fetch('/api/buy', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ itemName, quantity }),
    });

    const result = await response.json();
    if (response.ok) {
      showConfirmationPopup(result.message || `✅ Purchase successful! You bought ${quantity} x "${itemName}".`);
      // Re-fetch the Volt balance here:
      fetchVoltBalance();
    } else {
      showConfirmationPopup(`❌ Purchase failed: ${result.error}`);
    }
  } catch (error) {
    console.error('Error processing purchase:', error);
    showConfirmationPopup('❌ An error occurred while processing your purchase.');
  }
}


/**
 * Show a simple confirmation message popup.
 * @param {string} message - The message to display.
 */
function showConfirmationPopup(message) {
  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';
  
  const modalBox = document.createElement('div');
  modalBox.className = 'modal-box';
  modalBox.innerHTML = `
    <p>${message}</p>
    <button class="confirm-button" id="closeModal">OK</button>
  `;

  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  document.getElementById('closeModal').addEventListener('click', () => {
    modalOverlay.remove();
  });
}



// ================================================
// INVENTORY SECTION
// ================================================
const showInventoryButton = document.getElementById('showInventoryButton');
const inventorySection = document.getElementById('inventorySection');
const inventoryItems = document.getElementById('inventoryItems');

// This function fetches the user’s inventory from /api/inventory
async function fetchInventory() {
  const token = localStorage.getItem('token');
  if (!token) {
    alert('Please log in first!');
    return;
  }

  try {
    currentInventoryRoutePath = '';
    const selfName = localStorage.getItem('username');
    currentProfileUserId = localStorage.getItem('discordUserID') || null;
    currentProfileUsername = selfName || currentProfileUserId;
    currentProfileRoutePath = selfName
      ? `username/${encodeURIComponent(selfName)}`
      : (currentProfileUserId ? encodeURIComponent(currentProfileUserId) : null);
    setInventoryHeader(selfName, true, currentProfileUserId);
    const response = await fetch('/api/inventory', {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error('Failed to fetch inventory');
    }

    const data = await response.json();
    const inventoryItems = document.getElementById('inventoryItems');
    inventoryItems.innerHTML = ''; // Clear existing content

    if (!data.length) {
      inventoryItems.innerHTML = '<p class="no-items">There are no items in this inventory.</p>';
      return;
    }

    data.forEach((item) => {
      const itemContainer = document.createElement('div');
      itemContainer.className = 'inventory-item raffle-item bg-content border border-accent rounded-lg p-3 my-2 shadow-md text-primary';

      // Item title
      const itemTitle = document.createElement('h3');
      itemTitle.className = 'font-bold text-highlight uppercase tracking-wide text-center';
      itemTitle.textContent = `${item.name} (Qty: ${item.quantity})`;
      itemContainer.appendChild(itemTitle);

      // Item description
      const descriptionSpan = document.createElement('p');
      descriptionSpan.className = 'text-body text-primary';
      descriptionSpan.innerHTML = item.description.replace(
        /\[([^\]]+)\]\(([^)]+)\)/g,
        '<a href="$2" target="_blank" class="link">$1</a>'
      );
      itemContainer.appendChild(descriptionSpan);

      // Click event for using the item
      itemContainer.addEventListener('click', async () => {
        const command = `%use "${item.name}"`;
        try {
          await navigator.clipboard.writeText(command);
          alert(`Copied to clipboard: ${command}\n\nClick OK to go to Discord and use your item!`);
        } catch (err) {
          console.error('Clipboard copy failed:', err);
          alert('Failed to copy. Please copy manually.');
        }
        window.open('https://discord.com/channels/1014872741846974514/1336779333641179146', '_blank');
      });

      inventoryItems.appendChild(itemContainer);
    });
  } catch (error) {
    console.error('Error fetching inventory:', error);
    inventoryItems.innerHTML = '<p class="error-text text-red-500">Error loading inventory.</p>';
  }
}


if (showInventoryButton) {
  showInventoryButton.addEventListener('click', () => {
    fetchInventory();
    // showSection('inventorySection') is your existing utility to display sections
    showSection('inventorySection');
  });
}


  // ------------------------------
// Jobs Section (with Clickable Assignment)
// ------------------------------
const showJobListButton = document.getElementById('showJobListButton');
const jobListContent = document.getElementById('jobListContent');

async function resolveUsername(userId) {
  try {
    const res = await fetch(`/api/resolveUser/${userId}`, {
      headers: getAuthHeaders(),
    });
    if (!res.ok) throw new Error(`Failed to fetch username for ${userId}`);
    const data = await res.json();
    return data.username || `UnknownUser (${userId})`;
  } catch (error) {
    console.error('Error resolving username:', error);
    return `UnknownUser (${userId})`;
  }
}

async function resolveChannelName(channelId) {
  try {
    const res = await fetch(`/api/resolveChannel/${channelId}`);
    if (!res.ok) throw new Error(`Failed to fetch channel name for ${channelId}`);
    const data = await res.json();
    return data.channelName || `UnknownChannel (${channelId})`;
  } catch (error) {
    console.error('Error resolving channel name:', error);
    return `UnknownChannel (${channelId})`;
  }
}

async function fetchJobs() {
  try {
    jobListContent.innerHTML = '<p>Loading Quests...</p>';
    const res = await fetch('/api/jobs');
    const jobs = await res.json();

    if (!jobs.length) {
      jobListContent.innerHTML = '<p class="no-jobs-message">No quests available at the moment. Please check back later.</p>';
      return;
    }

    jobListContent.innerHTML = '';
    const jobList = document.createElement('div');
    jobList.className = 'job-list';

    for (const job of jobs) {
      let description = job.description;
      const userIdMatches = description.match(/<@(\d+)>/g) || [];
      const uniqueUserIds = [...new Set(userIdMatches.map(match => match.slice(2, -1)))];
      const userMappings = {};

      await Promise.all(uniqueUserIds.map(async (userId) => {
        userMappings[userId] = await resolveUsername(userId);
      }));

      for (const userId in userMappings) {
        description = description.replace(
          new RegExp(`<@${userId}>`, 'g'),
          `<a href="https://discord.com/users/${userId}" target="_blank" class="link">@${userMappings[userId]}</a>`
        );
      }

      const channelIdMatches = description.match(/<#(\d+)>/g) || [];
      const GUILD_ID = "1014872741846974514"; // your server ID

      await Promise.all(channelIdMatches.map(async (match) => {
        const channelId = match.slice(2, -1);
        const channelName = await resolveChannelName(channelId);
        description = description.replace(
          new RegExp(`<#${channelId}>`, 'g'),
          `<a href="https://discord.com/channels/${GUILD_ID}/${channelId}" target="_blank" class="link">#${channelName}</a>`
        );
      }));
      

      description = description.replace(
        /\[([^\]]+)\]\(([^)]+)\)/g,
        '<a href="$2" target="_blank" class="link">$1</a>'
      );

      const jobItem = document.createElement('div');
      jobItem.className = 'job-item clickable-job';
      jobItem.dataset.jobId = job.jobID;
      jobItem.innerHTML = `<p><strong>Quest:</strong> ${description}</p>`;

      if (job.assignees && Array.isArray(job.assignees) && job.assignees.length > 0) {
        const assigneeLinks = await Promise.all(job.assignees.map(async (userId) => {
          const username = await resolveUsername(userId);
          return `<a href="https://discord.com/users/${userId}" target="_blank" class="link">@${username}</a>`;
        }));
        jobItem.innerHTML += `<p>Assigned to: ${assigneeLinks.join(', ')}</p>`;
      } else {
        jobItem.innerHTML += `<p>Not assigned</p>`;
      }

      // Click event to assign the user to this job
      jobItem.addEventListener('click', () => {
        assignUserToJob(job.jobID);
      });

      jobList.appendChild(jobItem);
    }

    jobListContent.appendChild(jobList);
  } catch (error) {
    console.error('Error fetching jobs:', error.message, error.stack);
    jobListContent.innerHTML = '<p>Error loading jobs. Please try again later.</p>';
  }
}

// Assigns user to a job when clicked
async function assignUserToJob(jobID) {
  const token = localStorage.getItem('token');
  if (!token) {
    alert('Please log in first!');
    return;
  }

  try {
    console.log(`[DEBUG] Sending request to assign job:`, { jobID });

    const response = await fetch('/api/assign-job', { // ✅ Ensure correct endpoint
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jobID }),
    });

    const result = await response.json();
    console.log(`[DEBUG] Quest assignment response:`, result);

    if (response.ok) {
      showConfirmationPopup(`✅ Successfully assigned to quest: "${result.job.description}"`);
      fetchJobs(); // Refresh the job list
      fetchQuestStatus();
    } else {
      showConfirmationPopup(`❌ Quest assignment failed: ${result.error}`);
    }
  } catch (error) {
    console.error(`[ERROR] Error assigning quest:`, error);
    showConfirmationPopup('❌ Error assigning quest.');
  }
}



// Show the job list when the button is clicked
if (showJobListButton) {
  showJobListButton.addEventListener('click', () => {
    fetchJobs();
    showSection('jobList');
  });
}

const showXQuestsButton = document.getElementById('showXQuestsButton');
const xQuestSubmissionForm = document.getElementById('xQuestSubmissionForm');
const submitXQuestButton = document.getElementById('submitXQuestButton');

if (showXQuestsButton) {
  showXQuestsButton.addEventListener('click', () => showSection('xQuestsSection'));
}

if (xQuestSubmissionForm) {
  xQuestSubmissionForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = getAuthToken();
    if (!token) {
      showStyledAlert('⚠️ Please log in before submitting an X quest.', 3000);
      return;
    }

    const actions = Array.from(document.querySelectorAll('input[name="xQuestAction"]:checked'))
      .map((input) => input.value);
    const tweetLink = document.getElementById('xQuestTweetLink')?.value.trim();
    if (!actions.length) {
      showStyledAlert('⚠️ Please check at least one completed X action.', 3000);
      return;
    }
    if (!tweetLink) {
      showStyledAlert('⚠️ Please paste a tweet link.', 3000);
      return;
    }

    if (submitXQuestButton) submitXQuestButton.disabled = true;
    try {
      const response = await fetch('/api/submit-x', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ actions, tweetLink }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Failed to submit X quest.');

      xQuestSubmissionForm.reset();
      showStyledAlert('✅ X quest submitted successfully!', 3000);
    } catch (error) {
      console.error('❌ Error submitting X quest:', error);
      showStyledAlert(`❌ ${error.message}`, 3000);
    } finally {
      if (submitXQuestButton) submitXQuestButton.disabled = false;
    }
  });
}

document.addEventListener('click', (event) => {
  if (event.target && event.target.id === 'quitJobButton') {
    console.log("🛑 Quit Job button clicked!");
    quitJob();
  }
});

async function quitJob() {
  console.log("🚀 Sending request to quit job...");

  const token = localStorage.getItem('token');
  if (!token) {
    showConfirmationPopup('❌ You must be logged in to quit your quest.');
    return;
  }

  try {
    const response = await fetch('/api/quit-job', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });

    console.log("🔄 API Response:", response);

    const result = await response.json();
    console.log("📢 Server Response:", result);

    if (response.ok) {
      showConfirmationPopup(`✅ ${result.message}`);
      fetchJobs(); // Refresh job list after quitting
      fetchQuestStatus();
    } else {
      showConfirmationPopup(`❌ ${result.error}`);
    }
  } catch (error) {
    console.error('❌ Error quitting job:', error);
    showConfirmationPopup('❌ Failed to quit quest. Please try again later.');
  }
}

let isQuestSubmissionInFlight = false;

function createQuestSubmissionRequestId() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function setQuestSubmissionInFlight(isInFlight) {
  isQuestSubmissionInFlight = isInFlight;
  const submitButton = document.getElementById("sendSubmissionButton");
  if (submitButton) submitButton.disabled = isInFlight;
}

document.addEventListener("click", async (event) => {
  const modal = document.getElementById("jobSubmissionModal");
  const jobDescriptionElement = document.getElementById("jobSubmissionText");

  // ✅ Capture job selection when clicking a job from the list
  if (event.target.closest(".clickable-job")) {
    const jobItem = event.target.closest(".clickable-job");
    localStorage.setItem("selectedJobID", jobItem.dataset.jobId);
    console.log(`📌 Job selected, ID: ${jobItem.dataset.jobId}`);
  }

  // ✅ Open modal when clicking "Submit Task" button
  if (event.target.closest("#submitJobButton")) {
    console.log("✅ Submit Quest button clicked!");
    if (modal) {
      modal.style.display = "flex";
      console.log("📌 Submission modal is now visible.");

      setTimeout(() => {
        jobDescriptionElement.focus();
      }, 100);
    } else {
      console.error("❌ Submission modal not found!");
    }
  }

  // ✅ Close modal when clicking "Cancel"
  if (event.target.closest("#cancelSubmissionButton")) {
    if (modal) {
      modal.style.display = "none";
      console.log("❌ Submission modal closed.");
    }
  }

  // ✅ Handle job submission
  if (event.target.closest("#sendSubmissionButton")) {
    console.log("🚀 Confirm job submission button clicked!");

    if (isQuestSubmissionInFlight) return;

    const selectedJobID = localStorage.getItem("selectedJobID");
    if (!selectedJobID) {
      showStyledAlert("⚠️ Please select a quest first.", 3000);
      return;
    }

    const job = await getJobById(selectedJobID);
    if (!job) {
      showStyledAlert("❌ Quest not found! Please select a valid quest.", 3000);
      return;
    }

    console.log(`📌 Using job title from database: ${job.description}`);

    if (!jobDescriptionElement) {
      console.error("❌ Job description field not found!");
      return;
    }

    const jobDescription = jobDescriptionElement.value.trim();
    const jobImageElement = document.getElementById("jobSubmissionImage");
    const jobImage = jobImageElement.files[0];

    if (!jobDescription) {
      showStyledAlert("⚠️ Please provide a task description.", 3000);
      return;
    }

    const userId = localStorage.getItem("discordUserID");
    if (!userId) {
      showStyledAlert("⚠️ User ID is missing. Please log in again.", 3000);
      return;
    }

    console.log(`📤 Preparing job submission:`, {
      userID: userId,
      title: job.description,
      description: jobDescription,
      image: jobImage ? jobImage.name : "No image uploaded"
    });

    const requestId = createQuestSubmissionRequestId();
    setQuestSubmissionInFlight(true);

    const sendQuestSubmission = async (confirmedDuplicate = false) => {
      const formData = new FormData();
      formData.append("title", job.description);
      formData.append("description", jobDescription);
      formData.append("jobID", selectedJobID);
      formData.append("requestId", requestId);
      formData.append("confirmedDuplicate", String(confirmedDuplicate));
      if (jobImage) formData.append("image", jobImage);

      try {
        const response = await fetch("/api/submit-job", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${localStorage.getItem("token")}`,
          },
          body: formData,
        });

        const result = await response.json();
        console.log("📥 Server response:", result);

        if (response.status === 409 && result.confirmationRequired) {
          customConfirm(
            "Are you sure you want to beep boop the same quest twice?",
            () => sendQuestSubmission(true),
            () => setQuestSubmissionInFlight(false)
          );
          return;
        }

        setQuestSubmissionInFlight(false);
        if (response.ok) {
          showStyledAlert(result.duplicateRequest
            ? "✅ This quest submission was already received."
            : "✅ Quest submitted successfully!", 3000);
          modal.style.display = "none";
          fetchQuestStatus();
        } else {
          showStyledAlert(`❌ Submission failed: ${result.error}`, 3000);
        }
      } catch (error) {
        setQuestSubmissionInFlight(false);
        console.error("❌ Error submitting job:", error);
        showStyledAlert("❌ Failed to submit quest.", 3000);
      }
    };

    sendQuestSubmission();
  }
});

/* 🔥 Improved Image Upload UX */
const jobImageElement = document.getElementById("jobSubmissionImage");
const previewContainer = document.getElementById("imagePreviewContainer");
const previewImage = document.getElementById("imagePreview");
const removeImageButton = document.getElementById("removeImage");
const dropArea = document.getElementById("dropArea");
const maxFileSize = 5 * 1024 * 1024; // 5MB Limit

jobImageElement.addEventListener("change", () => handleFileUpload(jobImageElement.files[0]));

dropArea.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropArea.style.borderColor = "blue";
});

dropArea.addEventListener("dragleave", () => {
  dropArea.style.borderColor = "#ccc";
});

dropArea.addEventListener("drop", (e) => {
  e.preventDefault();
  dropArea.style.borderColor = "#ccc";

  const file = e.dataTransfer.files[0];
  if (file) {
    jobImageElement.files = e.dataTransfer.files;
    handleFileUpload(file);
  }
});

function handleFileUpload(file) {
  if (!file) return;

  if (!file.type.startsWith("image/")) {
    showStyledAlert("⚠️ Please upload a valid image file.", 3000);
    return;
  }

  if (file.size > maxFileSize) {
    showStyledAlert("⚠️ File is too large. Please upload an image smaller than 5MB.", 3000);
    return;
  }

  const reader = new FileReader();
  reader.onload = function (e) {
    previewImage.src = e.target.result;
    previewContainer.style.display = "block";
  };
  reader.readAsDataURL(file);
}

removeImageButton.addEventListener("click", () => {
  jobImageElement.value = "";
  previewContainer.style.display = "none";
});

/* 🔥 Styled Alert Function */
function showStyledAlert(message, duration = 3000) {
  let alertBox = document.getElementById("customAlert");

  if (!alertBox) {
    alertBox = document.createElement("div");
    alertBox.id = "customAlert";
    alertBox.classList.add("custom-alert");
    document.body.appendChild(alertBox);
  }

  alertBox.textContent = message;
  alertBox.style.opacity = "1";
  alertBox.style.animation = "slideIn 0.5s forwards";

  setTimeout(() => {
    alertBox.style.animation = "slideOut 0.5s forwards";
  }, duration);
}

/* 🔥 Fetch Job by ID */
async function getJobById(jobID) {
  try {
    const res = await fetch('/api/jobs');
    if (!res.ok) throw new Error(`Failed to fetch jobs: ${res.status} ${res.statusText}`);

    const jobs = await res.json();
    return jobs.find(j => j.jobID == jobID) || null;
  } catch (error) {
    console.error('Error fetching /api/jobs:', error);
    return null;
  }
}








// ------------------------------
// Giveaways Section (Clickable Entry)
// ------------------------------
const showGiveawayListButton = document.getElementById('showGiveawayListButton');
const giveawayItems = document.getElementById('giveawayItems');

/**
 * Fetches active giveaways from the API and renders them.
 * Users can click on a giveaway to enter.
 */
async function fetchGiveaways() {
  try {
    const res = await fetch('/api/giveaways/active');
    const giveaways = await res.json();

    if (!giveaways.length) {
      giveawayItems.innerHTML = '<p>No active giveaways at the moment.</p>';
      return;
    }

    giveawayItems.innerHTML = ''; // Clear previous content

    const options = { month: 'long', day: 'numeric', hour: 'numeric', minute: 'numeric', hour12: true };

    // Fetch entry counts for all giveaways
    for (const g of giveaways.reverse()) {
      const timestamp = g.end_time.toString().length === 10 ? g.end_time * 1000 : g.end_time;
      const endTime = new Date(timestamp).toLocaleString(undefined, options);

      // Fetch the entry count for this giveaway
      let entryCount = 0;
      try {
        const entryRes = await fetch(`/api/giveaways/${g.id}/entries`);
        const entryData = await entryRes.json();
        entryCount = entryData.entryCount || 0;
      } catch (error) {
        console.error(`Error fetching entry count for giveaway ${g.id}:`, error);
      }

      // Giveaway container
      const giveawayDiv = document.createElement('div');
      giveawayDiv.className = 'giveaway-item';
      giveawayDiv.setAttribute('data-giveaway-id', g.id);

      // Giveaway name
      const namePara = document.createElement('p');
      namePara.className = 'giveaway-name';
      namePara.textContent = g.giveaway_name;
      giveawayDiv.appendChild(namePara);

      // Giveaway details
      const detailsDiv = document.createElement('div');
      detailsDiv.className = 'giveaway-content';
      detailsDiv.innerHTML = `
        <p><strong>Prize:</strong> ${g.prize}</p>
        <p><strong>Winners:</strong> ${g.winners}</p>
        <p><strong>Entries:</strong> ${entryCount}</p>
        <p><strong>End Time:</strong> ${endTime}</p>
      `;
      giveawayDiv.appendChild(detailsDiv);

      // Click event: Enter the giveaway
      giveawayDiv.addEventListener('click', async () => {
        await enterGiveaway(g.id);
      });

      giveawayItems.appendChild(giveawayDiv);
    }
  } catch (error) {
    console.error('Error fetching giveaways:', error);
    giveawayItems.innerHTML = '<p>Error loading giveaways.</p>';
  }
}


/**
 * Sends a request to enter the giveaway.
 * @param {number} giveawayId - The ID of the giveaway.
 */
async function enterGiveaway(giveawayId) {
  const token = localStorage.getItem('token');
  if (!token) {
    alert('You must be logged in to enter giveaways.');
    return;
  }

  try {
    const res = await fetch('/api/giveaways/enter', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ giveawayId }),
    });

    const result = await res.json();

    if (res.ok) {
      if (result.joined) {
        showConfirmationPopup(`🎉 Successfully entered the giveaway!`);
      } else if (result.alreadyEntered) {
        showConfirmationPopup(`✅ You have already entered this giveaway.`);
      } else {
        showConfirmationPopup(`❌ Unable to enter the giveaway.`);
      }

      fetchGiveaways(); // Refresh list after status change
    } else {
      showConfirmationPopup(`❌ Failed to enter giveaway: ${result.error}`);
    }

  } catch (error) {
    console.error('Error entering giveaway:', error);
    showConfirmationPopup('❌ An error occurred while entering.');
  }
}


/**
 * Displays a confirmation popup.
 * @param {string} message - Message to show in the popup.
 */
function showConfirmationPopup(message) {
  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';

  const modalBox = document.createElement('div');
  modalBox.className = 'modal-box';
  modalBox.innerHTML = `
    <p>${message}</p>
    <button class="confirm-button" id="closeModal">OK</button>
  `;

  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  document.getElementById('closeModal').addEventListener('click', () => {
    modalOverlay.remove();
  });
}

// Button event listener to show giveaways
if (showGiveawayListButton) {
  showGiveawayListButton.addEventListener('click', () => {
    fetchGiveaways();
    showSection('giveawayList');
  });
}


// ------------------------------
// Login Section & Authentication
// ------------------------------
console.log('⚡ script.js is being executed!');

const loginButton = document.getElementById('submitLogin');
const loginForm = document.getElementById('loginForm');
const usernameInput = document.getElementById('loginUsername');
const passwordInput = document.getElementById('loginPassword');
const usernameLabel = document.querySelector("label[for='loginUsername']");
const passwordLabel = document.querySelector("label[for='loginPassword']");
const discordLoginButton = document.getElementById('discordLoginButton');
const voltMenuContainer = document.getElementById('voltMenuContainer');
const sendChatButton = document.getElementById('sendChatButton');
const chatInput = document.getElementById('chatInput');
const chatForm = document.getElementById('chatForm');
const chatCharacterCount = document.getElementById('chatCharacterCount');
const chatNewMessagesButton = document.getElementById('chatNewMessages');
const adminAddJobButton = document.getElementById('adminAddJob');

// Ensure Volt elements are hidden initially
if (voltMenuContainer) voltMenuContainer.style.display = 'none';

// Check if user is already logged in
const token = localStorage.getItem("token");

if (token) {
  console.log("✅ User is already logged in");
  showPostLoginButtons(); // Show inventory & logout buttons immediately
}

if (loginButton) {
  console.log("✅ Login button found:", loginButton);

  loginButton.addEventListener("click", async (event) => {
    console.log("🚀 Login button clicked!");

    let username = usernameInput.value.trim().toLowerCase(); // Convert to lowercase
    const password = passwordInput.value;

    if (!username || !password) {
      console.error("❌ Please enter both username and password.");
      alert("Please enter both username and password.");
      return;
    }

    try {
      console.log("🔄 Sending login request...");

      const response = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });

      const data = await response.json();

      if (response.ok) {
        console.log("✅ Login successful:", data);

        // ✅ Store JWT token & user ID in localStorage
        localStorage.setItem("token", data.token);
        localStorage.setItem("discordUserID", data.userId); // Store user ID
        if (data.username) {
          localStorage.setItem('username', data.username);
        }
        cachedAdminStatus = null;

        console.log(`✅ Stored Discord User ID: ${data.userId}`);

        // Show the post-login buttons (Inventory & Logout)
        showPostLoginButtons();
        if (getRequestedReviewAnnouncementId()) {
          window.location.hash = '#admin/reviews';
        }
      } else {
        console.error("❌ Login failed:", data.message);
        alert(`Login failed: ${data.message}`);
      }
    } catch (error) {
      console.error("❌ Error during login:", error);
      alert("An error occurred. Please try again.");
    }
  });
} else {
  console.error("❌ Login button NOT found!");
}

if (discordLoginButton) {
  discordLoginButton.addEventListener('click', () => {
    const announcementId = getRequestedReviewAnnouncementId();
    if (announcementId) {
      sessionStorage.setItem('discordLoginReviewAnnouncement', String(announcementId));
    } else {
      sessionStorage.removeItem('discordLoginReviewAnnouncement');
    }
    window.location.href = '/auth/discord';
  });
}

if (adminAddJobButton) {
  adminAddJobButton.addEventListener('click', async () => {
    const token = localStorage.getItem('token');
    if (!token) return;
    buildEditModal('Add Quest', [
      { key: 'description', label: 'Description', value: '' },
      { key: 'cooldown_value', label: 'Cooldown Amount', value: '', type: 'number' },
      {
        key: 'cooldown_unit',
        label: 'Cooldown Unit',
        value: '',
        type: 'select',
        options: [
          { label: 'None', value: '' },
          { label: 'Minute', value: 'minute' },
          { label: 'Hour', value: 'hour' },
          { label: 'Day', value: 'day' },
          { label: 'Month', value: 'month' },
        ],
      },
    ], async (data) => {
      const description = String(data.description || '').trim();
      if (!description) {
        showStyledAlert('⚠️ Please enter a description.', 3000);
        return;
      }
      if (data.cooldown_value && !data.cooldown_unit) {
        showStyledAlert('⚠️ Please choose a cooldown unit.', 3000);
        return;
      }
      if (data.cooldown_unit && !data.cooldown_value) {
        showStyledAlert('⚠️ Please enter a cooldown amount.', 3000);
        return;
      }
      if (data.cooldown_value) {
        const parsed = Number(data.cooldown_value);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          showStyledAlert('⚠️ Cooldown must be a positive number.', 3000);
          return;
        }
      }
      const result = await adminActionRequest('/api/admin/joblist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          description,
          cooldown_value: data.cooldown_value ? Math.floor(Number(data.cooldown_value)) : null,
          cooldown_unit: data.cooldown_unit || null,
        }),
      });
      if (result.ok) loadAdminJoblist();
    });
  });
}

function formatAnalyticsNumber(value) {
  return new Intl.NumberFormat().format(Number(value || 0));
}

function updateReviewCharacterCount() {
  const draft = document.getElementById('reviewDraft');
  const count = document.getElementById('reviewCharacterCount');
  if (draft && count) count.textContent = `${draft.value.length.toLocaleString()} / 2,000`;
}

function formatReviewTime(timestamp, timeZone) {
  if (!timestamp) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(Number(timestamp) * 1000));
}

function formatReviewPeriod(period, timeZone) {
  if (!period?.since || !period?.until) return 'period not selected';
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return `${formatter.format(new Date(Number(period.since) * 1000))} – ${formatter.format(new Date((Number(period.until) - 1) * 1000))}`;
}

function setReviewChannels(channels, defaultChannelId, preferredChannelId = null) {
  const select = document.getElementById('reviewChannel');
  currentReviewChannels = Array.isArray(channels) ? channels : [];
  if (!select) return;
  select.innerHTML = currentReviewChannels.length
    ? currentReviewChannels.map((channel) => `<option value="${escapeHtml(channel.id)}">${escapeHtml(channel.name)}</option>`).join('')
    : '<option value="">No channels configured</option>';
  const requested = preferredChannelId || defaultChannelId;
  currentReviewChannelId = currentReviewChannels.some((channel) => channel.id === requested)
    ? requested
    : (currentReviewChannels[0]?.id || null);
  select.value = currentReviewChannelId || '';
  select.disabled = !currentReviewChannels.length;
  renderReviewDestinationSummary();
}

function renderReviewDestinationSummary(customDateTime = null) {
  const summary = document.getElementById('reviewDestinationSummary');
  if (!summary) return;
  const channel = currentReviewChannels.find((item) => item.id === currentReviewChannelId);
  const timeZone = currentReviewPeriod?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const customInput = document.getElementById('customReviewDateTime');
  const customForm = document.getElementById('customReviewSchedule');
  const customOpen = Boolean(customForm && !customForm.hidden);
  const localSchedule = customDateTime ?? (customOpen ? customInput?.value : '');
  const when = customOpen
    ? (localSchedule ? `${localSchedule.replace('T', ' at ')} (${timeZone})` : 'Choose a custom send time')
    : (formatReviewTime(currentReviewScheduledAt, timeZone) || 'send time not selected');
  const period = formatReviewPeriod(currentReviewPeriod, timeZone);
  summary.innerHTML = `<span><strong>Where:</strong> ${escapeHtml(channel?.name || 'No channel selected')}<br><strong>When:</strong> ${escapeHtml(when)}<br><strong>Covers:</strong> ${escapeHtml(period)}</span>`;
}

async function loadReviewChartPreview(type, period) {
  reviewChartRequest?.abort();
  const preview = document.getElementById('reviewChartPreview');
  preview.hidden = type !== 'weekly' || !period?.since || !period?.until;
  if (preview.hidden) return;

  const request = new AbortController();
  reviewChartRequest = request;
  const status = document.getElementById('reviewChartStatus');
  const content = document.getElementById('reviewChartContent');
  const image = document.getElementById('reviewChartImage');
  const legend = document.getElementById('reviewChartLegend');
  document.getElementById('reviewChartPeriod').textContent = formatReviewPeriod(period, period.timeZone);
  content.hidden = true;
  status.textContent = 'Loading chart…';

  try {
    const params = new URLSearchParams({ since: period.since, until: period.until });
    const response = await fetch(`/api/admin/reviews/chart-preview?${params}`, {
      headers: getAuthHeaders(),
      signal: request.signal,
    });
    if (!response.ok) throw new Error('Chart preview request failed.');
    const { image: chartImage, sources } = await response.json();
    if (request.signal.aborted) return;
    legend.replaceChildren(...sources.map((source) => {
      const item = document.createElement('li');
      const swatch = document.createElement('span');
      swatch.className = 'review-chart-swatch';
      swatch.style.backgroundColor = source.color;
      swatch.setAttribute('aria-hidden', 'true');
      item.append(swatch, `${source.label} · ${formatAnalyticsNumber(source.amount)} Volts`);
      return item;
    }));
    image.src = chartImage;
    content.hidden = false;
    status.textContent = sources.length ? '' : 'No Volt rewards were recorded during this period.';
  } catch (error) {
    if (!request.signal.aborted) status.textContent = 'Could not load the chart preview.';
  }
}

function setReviewQueueEditMode(item = null) {
  const sendButton = document.getElementById('sendReviewAnnouncement');
  const cancelButton = document.getElementById('cancelReviewQueueEdit');
  editingReviewQueueId = item?.id || null;
  if (sendButton) sendButton.textContent = item ? 'Save Queue Edit' : 'Approve & Queue';
  if (cancelButton) cancelButton.hidden = !item;
  const customButton = document.getElementById('openCustomReviewSchedule');
  customButton.hidden = Boolean(item);
  customButton.setAttribute('aria-expanded', 'false');
  document.getElementById('customReviewSchedule').hidden = true;
  renderReviewDestinationSummary();
  void loadReviewChartPreview(currentReviewType, currentReviewPeriod);
}

function renderReviewDraftSlots() {
  const select = document.getElementById('reviewDraftSlot');
  if (!select) return;
  const selected = select.value || '1';
  select.innerHTML = [1, 2, 3].map((slot) => {
    const saved = currentReviewDrafts.find((draft) => Number(draft.slot) === slot);
    const label = saved
      ? `Slot ${slot} — saved ${new Date(Number(saved.updatedAt) * 1000).toLocaleDateString()}`
      : `Slot ${slot} — empty`;
    return `<option value="${slot}">${escapeHtml(label)}</option>`;
  }).join('');
  select.value = selected;
}

async function loadReviewDraftSlots(type = currentReviewType) {
  const response = await fetch(`/api/admin/reviews/drafts?type=${encodeURIComponent(type)}`, { headers: getAuthHeaders() });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || 'Could not load saved drafts.');
  if (type === currentReviewType) {
    currentReviewDrafts = payload.drafts || [];
    currentReviewDefaultScheduledAt = payload.scheduledAt;
    currentReviewDefaultPeriod = payload.period;
    renderReviewDraftSlots();
  }
}

async function loadReviewQueue() {
  const queue = document.getElementById('reviewQueue');
  if (!queue) return;
  try {
    const response = await fetch('/api/admin/reviews/queue', { headers: getAuthHeaders() });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.message || 'Could not load queue.');
    setReviewChannels(payload.channels, payload.defaultChannelId, currentReviewChannelId);
    currentReviewQueue = (payload.announcements || []).map((item) => ({ ...item, timeZone: payload.timeZone }));
    const active = currentReviewQueue.filter((item) => item.status !== 'sent').slice(0, 5);
    if (!active.length) {
      queue.innerHTML = '<span class="analytics-muted">No announcements currently queued.</span>';
      return;
    }
    queue.innerHTML = `<strong>Announcement queue</strong>${active.map((item) => {
      const when = formatReviewTime(item.scheduledAt, payload.timeZone);
      const period = formatReviewPeriod({ since: item.periodSince, until: item.periodUntil }, payload.timeZone);
      const error = item.lastError ? ` — ${escapeHtml(item.lastError)}` : '';
      const actions = item.status === 'queued'
        ? `<span class="review-queue-actions"><button type="button" class="review-action-button" data-review-edit="${item.id}">Edit</button><button type="button" class="review-action-button review-danger-button" data-review-delete="${item.id}">Delete</button></span>`
        : '';
      return `<div class="review-queue-item"><span>${escapeHtml(analyticsLabel(item.type))}</span><span class="review-queue-details"><strong>To:</strong> ${escapeHtml(item.channelName)} · <strong>Sends:</strong> ${escapeHtml(when)} · <strong>Covers:</strong> ${escapeHtml(period)} · ${escapeHtml(item.status)}${error}</span>${actions}</div>`;
    }).join('')}`;
  } catch (error) {
    queue.innerHTML = `<span class="review-error">${escapeHtml(error.message || 'Could not load queue.')}</span>`;
  }
}

async function openQueuedReviewAnnouncement(item) {
  if (!item || item.status !== 'queued') return false;
  const draft = document.getElementById('reviewDraft');
  const status = document.getElementById('reviewStatus');
  if (!draft || !status) return false;

  currentReviewType = item.type;
  currentReviewPeriod = {
    type: item.type,
    since: item.periodSince,
    until: item.periodUntil,
    timeZone: item.timeZone || currentReviewPeriod?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  currentReviewScheduledAt = item.scheduledAt;
  setReviewChannels(currentReviewChannels, currentReviewChannelId, item.channelId);
  draft.value = item.content;
  document.getElementById('reviewEditor').hidden = false;
  setReviewQueueEditMode(item);
  updateReviewCharacterCount();
  await loadReviewDraftSlots(item.type).catch(() => {});
  status.classList.remove('review-error');
  status.textContent = `Previewing queued ${item.type} announcement #${item.id}.`;
  draft.focus();
  return true;
}

async function generateReviewDraft(type) {
  const editor = document.getElementById('reviewEditor');
  const draft = document.getElementById('reviewDraft');
  const status = document.getElementById('reviewStatus');
  if (!editor || !draft || !status) return;

  status.classList.remove('review-error');
  status.textContent = `Generating ${type} announcement from current data…`;
  try {
    const response = await fetch(`/api/admin/reviews/draft?type=${encodeURIComponent(type)}`, {
      headers: getAuthHeaders(),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.message || 'Could not generate the announcement.');
    currentReviewType = payload.type;
    currentReviewPeriod = payload.period;
    currentReviewDefaultPeriod = payload.period;
    currentReviewScheduledAt = payload.scheduledAt;
    currentReviewDefaultScheduledAt = payload.scheduledAt;
    setReviewChannels(payload.channels, payload.defaultChannelId, payload.defaultChannelId);
    setReviewQueueEditMode();
    draft.value = payload.content;
    editor.hidden = false;
    updateReviewCharacterCount();
    const sendTime = formatReviewTime(payload.scheduledAt, payload.period.timeZone);
    if (!payload.channelConfigured) {
      status.textContent = 'Draft generated, but the announcement channel is not configured yet.';
    } else if (payload.type === 'weekly') {
      status.textContent = `Approval queues this for ${sendTime}. Statistics and the reward-source chart will refresh before sending. Add your notes under Highlights or below.`;
    } else {
      status.textContent = `Approval queues this for ${sendTime}.`;
    }
    await loadReviewDraftSlots(payload.type);
    draft.focus();
  } catch (error) {
    status.classList.add('review-error');
    status.textContent = error.message || 'Could not generate the announcement.';
  }
}

function getRequestedReviewAnnouncementId() {
  const value = new URLSearchParams(window.location.search).get('reviewAnnouncement');
  const id = Number(value);
  return /^\d+$/.test(value || '') && Number.isSafeInteger(id) && id > 0 ? id : null;
}

function initializeAdminReviews() {
  const panel = document.getElementById('adminReviewsPanel');
  const draft = document.getElementById('reviewDraft');
  const sendButton = document.getElementById('sendReviewAnnouncement');
  const customButton = document.getElementById('openCustomReviewSchedule');
  const customForm = document.getElementById('customReviewSchedule');
  const customDateTime = document.getElementById('customReviewDateTime');
  const customSubmit = customForm?.querySelector('button[type="submit"]');
  const channelSelect = document.getElementById('reviewChannel');
  const status = document.getElementById('reviewStatus');
  if (!panel || !draft || !sendButton || !customButton || !customForm || !customDateTime || !customSubmit || !channelSelect || !status) return;

  if (!panel.dataset.bound) {
    panel.dataset.bound = 'true';
    document.getElementById('generateWeeklyReview')?.addEventListener('click', () => generateReviewDraft('weekly'));
    document.getElementById('generateMonthlyReview')?.addEventListener('click', () => generateReviewDraft('monthly'));
    draft.addEventListener('input', updateReviewCharacterCount);
    channelSelect.addEventListener('change', () => {
      currentReviewChannelId = channelSelect.value || null;
      renderReviewDestinationSummary();
    });
    customDateTime.addEventListener('input', () => renderReviewDestinationSummary(customDateTime.value));
    document.getElementById('resetReviewDraft')?.addEventListener('click', () => generateReviewDraft(currentReviewType));
    document.getElementById('cancelReviewQueueEdit')?.addEventListener('click', () => generateReviewDraft(currentReviewType));
    document.getElementById('saveReviewDraft')?.addEventListener('click', async () => {
      const slot = Number(document.getElementById('reviewDraftSlot')?.value);
      const content = draft.value.trim();
      if (!content) {
        status.classList.add('review-error');
        status.textContent = 'The draft cannot be empty.';
        return;
      }
      if (currentReviewDrafts.some((item) => Number(item.slot) === slot)
          && !window.confirm(`Replace ${currentReviewType} draft slot ${slot}?`)) return;
      try {
        const response = await fetch(`/api/admin/reviews/drafts/${slot}`, {
          method: 'PUT',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            type: currentReviewType,
            content,
            periodSince: currentReviewPeriod?.since,
            periodUntil: currentReviewPeriod?.until,
            scheduledAt: currentReviewScheduledAt,
          }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.message || 'Could not save the draft.');
        await loadReviewDraftSlots();
        status.classList.remove('review-error');
        status.textContent = payload.message;
      } catch (error) {
        status.classList.add('review-error');
        status.textContent = error.message || 'Could not save the draft.';
      }
    });
    document.getElementById('loadReviewDraft')?.addEventListener('click', () => {
      const slot = Number(document.getElementById('reviewDraftSlot')?.value);
      const saved = currentReviewDrafts.find((item) => Number(item.slot) === slot);
      if (!saved) {
        status.classList.add('review-error');
        status.textContent = `There is no ${currentReviewType} draft in slot ${slot}.`;
        return;
      }
      draft.value = saved.content;
      currentReviewPeriod = saved.periodSince && saved.periodUntil
        ? { ...currentReviewDefaultPeriod, since: saved.periodSince, until: saved.periodUntil }
        : currentReviewDefaultPeriod;
      currentReviewScheduledAt = currentReviewDefaultScheduledAt;
      setReviewQueueEditMode();
      updateReviewCharacterCount();
      status.classList.remove('review-error');
      status.textContent = `Loaded ${currentReviewType} draft slot ${slot}.`;
      draft.focus();
    });
    document.getElementById('clearReviewDraft')?.addEventListener('click', async () => {
      const slot = Number(document.getElementById('reviewDraftSlot')?.value);
      const saved = currentReviewDrafts.find((item) => Number(item.slot) === slot);
      if (!saved) {
        status.classList.remove('review-error');
        status.textContent = `Draft slot ${slot} is already empty.`;
        return;
      }
      if (!window.confirm(`Clear ${currentReviewType} draft slot ${slot}?`)) return;
      try {
        const response = await fetch(`/api/admin/reviews/drafts/${slot}?type=${encodeURIComponent(currentReviewType)}`, {
          method: 'DELETE', headers: getAuthHeaders(),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.message || 'Could not clear the draft slot.');
        await loadReviewDraftSlots();
        status.classList.remove('review-error');
        status.textContent = payload.message;
      } catch (error) {
        status.classList.add('review-error');
        status.textContent = error.message || 'Could not clear the draft slot.';
      }
    });
    document.getElementById('reviewQueue')?.addEventListener('click', async (event) => {
      const editButton = event.target.closest('[data-review-edit]');
      const deleteButton = event.target.closest('[data-review-delete]');
      const id = Number(editButton?.dataset.reviewEdit || deleteButton?.dataset.reviewDelete);
      if (!id) return;
      const item = currentReviewQueue.find((announcement) => Number(announcement.id) === id);
      if (!item) return;
      if (editButton) {
        await openQueuedReviewAnnouncement(item);
        return;
      }
      if (!window.confirm(`Delete queued ${item.type} announcement #${item.id}?`)) return;
      try {
        const response = await fetch(`/api/admin/reviews/queue/${item.id}`, { method: 'DELETE', headers: getAuthHeaders() });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.message || 'Could not delete the announcement.');
        if (editingReviewQueueId === item.id) await generateReviewDraft(item.type);
        status.classList.remove('review-error');
        status.textContent = payload.message;
        await loadReviewQueue();
      } catch (error) {
        status.classList.add('review-error');
        status.textContent = error.message || 'Could not delete the announcement.';
      }
    });
    customButton.addEventListener('click', () => {
      customForm.hidden = !customForm.hidden;
      customButton.setAttribute('aria-expanded', String(!customForm.hidden));
      renderReviewDestinationSummary();
      if (!customForm.hidden) {
        document.getElementById('customReviewTimeZone').textContent = `(${currentReviewPeriod.timeZone})`;
        customDateTime.focus();
      }
    });
    async function submitReview(customTime = null) {
      if (sendButton.disabled) return;
      const content = draft.value.trim();
      if (!content) {
        status.classList.add('review-error');
        status.textContent = 'The announcement cannot be empty.';
        return;
      }
      if (!currentReviewChannelId) {
        status.classList.add('review-error');
        status.textContent = 'Choose an announcement channel before queueing.';
        return;
      }
      if (editingReviewQueueId) {
        if (!window.confirm('Save these changes to the queued announcement?')) return;
        sendButton.disabled = true;
        status.classList.remove('review-error');
        status.textContent = 'Saving queued announcement…';
        try {
          const response = await fetch(`/api/admin/reviews/queue/${editingReviewQueueId}`, {
            method: 'PATCH',
            headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ content, channelId: currentReviewChannelId }),
          });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(payload.message || 'Could not update the announcement.');
          status.textContent = payload.message;
          await loadReviewQueue();
        } catch (error) {
          status.classList.add('review-error');
          status.textContent = error.message || 'Could not update the announcement.';
        } finally {
          sendButton.disabled = false;
        }
        return;
      }
      const hasPlaceholders = /\[(?:Add|Recognize)\b/i.test(content);
      const timeZone = currentReviewPeriod?.timeZone;
      const scheduledLabel = customTime
        ? `${customTime.replace('T', ' at ')} (${timeZone})`
        : currentReviewPeriod
        ? formatReviewTime(currentReviewScheduledAt, currentReviewPeriod.timeZone)
        : 'the standard send time';
      const channelName = currentReviewChannels.find((channel) => channel.id === currentReviewChannelId)?.name || 'the selected channel';
      const coveredPeriod = formatReviewPeriod(currentReviewPeriod, timeZone);
      const confirmation = hasPlaceholders
        ? `This draft still contains bracketed placeholders. Approve and queue it to ${channelName} for ${scheduledLabel} anyway?\n\nCovers ${coveredPeriod}.`
        : `Approve and queue this announcement to ${channelName} for ${scheduledLabel}?\n\nCovers ${coveredPeriod}.`;
      if (!window.confirm(confirmation)) return;

      sendButton.disabled = true;
      customSubmit.disabled = true;
      status.classList.remove('review-error');
      status.textContent = 'Approving announcement…';
      try {
        const response = await fetch('/api/admin/reviews/queue', {
          method: 'POST',
          headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            type: currentReviewType,
            content,
            periodSince: currentReviewPeriod?.since,
            periodUntil: currentReviewPeriod?.until,
            scheduledAt: currentReviewScheduledAt,
            channelId: currentReviewChannelId,
            ...(customTime ? { customDateTime: customTime } : {}),
          }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          if (response.status === 409 && Number.isSafeInteger(payload.scheduledAt)) {
            currentReviewScheduledAt = payload.scheduledAt;
            currentReviewDefaultScheduledAt = payload.scheduledAt;
            renderReviewDestinationSummary();
            throw new Error(`The send time changed to ${formatReviewTime(payload.scheduledAt, timeZone)}. Approve again to use this time.`);
          }
          throw new Error(payload.message || 'Could not queue the announcement.');
        }
        status.textContent = `Approved and queued to ${channelName} for ${formatReviewTime(payload.scheduledAt, timeZone)}.`;
        if (customTime) {
          customForm.reset();
          customForm.hidden = true;
          customButton.setAttribute('aria-expanded', 'false');
        }
        await loadReviewQueue();
      } catch (error) {
        status.classList.add('review-error');
        status.textContent = error.message || 'Could not queue the announcement.';
      } finally {
        sendButton.disabled = false;
        customSubmit.disabled = false;
      }
    }
    sendButton.addEventListener('click', () => submitReview());
    customForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!customForm.hidden && !editingReviewQueueId) submitReview(customDateTime.value);
    });
  }

  const requestedAnnouncementId = getRequestedReviewAnnouncementId();
  loadReviewQueue().then(async () => {
    const requestedAnnouncement = requestedAnnouncementId
      ? currentReviewQueue.find((item) => Number(item.id) === requestedAnnouncementId)
      : null;
    if (await openQueuedReviewAnnouncement(requestedAnnouncement)) return;
    if (!draft.value) generateReviewDraft(currentReviewType);
  });
}

function analyticsLabel(value) {
  return String(value || 'other').replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function renderAnalyticsStats(containerId, stats, redemptionItems = []) {
  const container = document.getElementById(containerId);
  if (!container) return;

  container.innerHTML = stats.map(([label, value, note, expandable]) => {
    if (!expandable) {
      return `<article class="analytics-stat">
        <span>${escapeHtml(label)}</span>
        <strong>${formatAnalyticsNumber(value)}</strong>
        <small>${escapeHtml(note)}</small>
      </article>`;
    }

    const breakdownId = `${containerId}RedemptionBreakdown`;
    const breakdown = redemptionItems.length
      ? redemptionItems.map((entry) => `
          <div class="analytics-redemption-row">
            <span>${escapeHtml(entry.name || 'Unknown item')}</span>
            <strong>${formatAnalyticsNumber(entry.quantity)}</strong>
          </div>`).join('')
      : '<p class="analytics-muted">No redeemed items yet.</p>';

    return `<article class="analytics-stat analytics-stat-expandable">
      <button type="button" class="analytics-stat-toggle" aria-expanded="false" aria-controls="${breakdownId}">
        <span>${escapeHtml(label)}</span>
        <strong>${formatAnalyticsNumber(value)}</strong>
        <small class="analytics-stat-note">${escapeHtml(note)}</small>
        <span class="analytics-expand-hint">View breakdown</span>
      </button>
      <div id="${breakdownId}" class="analytics-redemption-breakdown" hidden>${breakdown}</div>
    </article>`;
  }).join('');

  const toggle = container.querySelector('.analytics-stat-toggle');
  toggle?.addEventListener('click', () => {
    const breakdown = document.getElementById(toggle.getAttribute('aria-controls'));
    if (!breakdown) return;
    const expanded = toggle.getAttribute('aria-expanded') === 'true';
    toggle.setAttribute('aria-expanded', String(!expanded));
    breakdown.hidden = expanded;
    const hint = toggle.querySelector('.analytics-expand-hint');
    if (hint) hint.textContent = expanded ? 'View breakdown' : 'Hide breakdown';
  });
}

function showAnalyticsTrackingStart(elementId, timestamp) {
  const element = document.getElementById(elementId);
  const date = new Date(Number(timestamp) * 1000);
  if (!element || !Number.isFinite(date.getTime())) return;

  element.textContent = `Tracking started on ${date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  })}.`;
  element.hidden = false;
}

function formatDateInputValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function setAnalyticsCustomRangeVisibility() {
  const rangeSelect = document.getElementById('analyticsRange');
  const customRange = document.getElementById('analyticsCustomRange');
  const fromInput = document.getElementById('analyticsFrom');
  const toInput = document.getElementById('analyticsTo');
  if (!rangeSelect || !customRange || !fromInput || !toInput) return;

  const today = new Date();
  const todayValue = formatDateInputValue(today);
  fromInput.max = todayValue;
  toInput.max = todayValue;
  if (!toInput.value) toInput.value = todayValue;
  if (!fromInput.value) fromInput.value = formatDateInputValue(new Date(today.getFullYear(), today.getMonth(), 1));
  customRange.hidden = rangeSelect.value !== 'custom';
}

function formatAnalyticsPeriod(period) {
  if (!period || !Number.isFinite(Number(period.since)) || !Number.isFinite(Number(period.until))) return '';
  const formatter = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const start = formatter.format(new Date(Number(period.since) * 1000));
  const end = formatter.format(new Date((Number(period.until) - 1) * 1000));
  return start === end ? start : `${start} – ${end}`;
}

function renderAnalyticsInsights(trends) {
  const container = document.getElementById('analyticsInsights');
  if (!container) return;

  const activeDays = (trends || []).filter((point) => Number(point.earned || 0) || Number(point.spent || 0));
  const earned = activeDays.reduce((total, point) => total + Number(point.earned || 0), 0);
  const spent = activeDays.reduce((total, point) => total + Number(point.spent || 0), 0);
  const busiestDay = activeDays.reduce((busiest, point) => {
    const activity = Number(point.earned || 0) + Number(point.spent || 0);
    return !busiest || activity > busiest.activity ? { ...point, activity } : busiest;
  }, null);
  const busiestDate = busiestDay
    ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
      .format(new Date(`${busiestDay.day}T00:00:00Z`))
    : 'No activity';
  const insights = [
    ['Net Volts added', earned - spent, 'Earned minus spent'],
    ['Average earned', activeDays.length ? Math.round(earned / activeDays.length) : 0, 'Per active day'],
    ['Most active day', busiestDate, busiestDay ? `${formatAnalyticsNumber(busiestDay.activity)} Volts moved` : 'Nothing recorded'],
    ['Active days', activeDays.length, 'Days with earning or spending'],
  ];

  container.innerHTML = insights.map(([label, value, note]) => `
    <div class="analytics-insight">
      <span>${escapeHtml(label)}</span>
      <strong>${typeof value === 'number' ? formatAnalyticsNumber(value) : escapeHtml(value)}</strong>
      <small>${escapeHtml(note)}</small>
    </div>
  `).join('');
}

async function loadAdminAnalytics() {
  const loading = document.getElementById('analyticsLoading');
  const content = document.getElementById('analyticsContent');
  const rangeSelect = document.getElementById('analyticsRange');
  const fromInput = document.getElementById('analyticsFrom');
  const toInput = document.getElementById('analyticsTo');
  const applyButton = document.getElementById('analyticsApplyRange');
  if (!loading || !content || !rangeSelect) return;

  if (!rangeSelect.dataset.bound) {
    rangeSelect.dataset.bound = 'true';
    rangeSelect.addEventListener('change', () => {
      setAnalyticsCustomRangeVisibility();
      loadAdminAnalytics();
    });
    applyButton?.addEventListener('click', loadAdminAnalytics);
  }
  setAnalyticsCustomRangeVisibility();

  const params = new URLSearchParams({ range: rangeSelect.value });
  if (rangeSelect.value === 'custom') {
    if (!fromInput?.value || !toInput?.value || fromInput.value > toInput.value) {
      loading.style.display = 'block';
      loading.textContent = 'Choose a valid start and end date.';
      content.style.display = 'none';
      return;
    }
    params.set('from', fromInput.value);
    params.set('to', toInput.value);
  }

  loading.style.display = 'block';
  loading.textContent = 'Loading analytics…';
  content.style.display = 'none';

  try {
    const response = await fetch(`/api/admin/analytics?${params}`, {
      headers: getAuthHeaders(),
    });
    if (!response.ok) {
      const errorPayload = await response.json().catch(() => ({}));
      throw new Error(errorPayload.message || 'Failed to load analytics.');
    }
    const data = await response.json();
    showAnalyticsTrackingStart('analyticsTrackingStart', data.collectionStartedAt);
    const periodLabel = document.getElementById('analyticsPeriodLabel');
    if (periodLabel) periodLabel.textContent = data.range === 'all' ? 'Showing all recorded activity' : `Snapshot: ${formatAnalyticsPeriod(data.period)}`;

    const stats = [
      ['Volts earned', data.summary.earned, 'Quest, call, and reward earnings'],
      ['Volts spent', data.summary.spent, 'Member spending'],
      ['Volts transferred', data.summary.transferred, 'Sent to members'],
      ['Items redeemed', data.summary.redeemed, 'Item redemptions', true],
      ['In circulation', data.summary.circulation, 'Current Volt balances'],
      ['Members', data.summary.members, `${formatAnalyticsNumber(data.summary.activeMembers)} active in range`],
    ];
    renderAnalyticsStats('analyticsSummary', stats, data.redemptionItems || []);

    const specialItems = Array.isArray(data.specialItems) ? data.specialItems : [];
    const specialItemsElement = document.getElementById('analyticsSpecialItems');
    if (specialItemsElement) {
      specialItemsElement.innerHTML = specialItems.length
        ? specialItems.map((item) => `
          <div class="analytics-row">
            <span>${escapeHtml(item.name)}<small class="analytics-item-breakdown">${formatAnalyticsNumber(item.inInventory)} unclaimed · ${formatAnalyticsNumber(item.redeemed)} redeemed · ${formatAnalyticsNumber(item.usedAsPayment)} spent</small></span>
            <strong>${formatAnalyticsNumber(item.givenOut)}</strong>
          </div>
        `).join('')
        : '<p class="analytics-muted">No special-item totals are available.</p>';
    }

    const progression = data.progression || {};
    const progressionElement = document.getElementById('analyticsProgression');
    if (progressionElement) {
      const sourceRows = (progression.sourceDistribution || []).slice(0, 6)
        .map((source) => `${escapeHtml(analyticsLabel(source.source))}: ${formatAnalyticsNumber(source.xp)} XP`).join(' · ');
      progressionElement.innerHTML = `
        <div class="analytics-insight-grid">
          <div><strong>${formatAnalyticsNumber(progression.totalXP || 0)}</strong><span>XP awarded</span></div>
          <div><strong>${formatAnalyticsNumber(progression.activeMembers || 0)}</strong><span>XP earners</span></div>
          <div><strong>${formatAnalyticsNumber(progression.averageLevel || 1)}</strong><span>Average level</span></div>
          <div><strong>${formatAnalyticsNumber(progression.membersReachingLevels || 0)}</strong><span>Members leveling up</span></div>
        </div>
        <p class="analytics-muted">${sourceRows || 'No XP activity in this period.'}</p>
        <p class="analytics-muted">Consistency completion: weekly ${formatAnalyticsNumber(progression.consistencyRates?.weekly || 0)}% · monthly ${formatAnalyticsNumber(progression.consistencyRates?.monthly || 0)}%</p>
      `;
    }

    const activity = [
      ['Quests completed', data.activity.quests],
      ['Shop items purchased', data.activity.shopPurchases],
      ['Giveaway entries', data.activity.giveawayEntries],
      ['Raffle entries', data.activity.raffleTickets],
    ];
    document.getElementById('analyticsActivity').innerHTML = activity.map(([label, value]) =>
      `<div class="analytics-row"><span>${escapeHtml(label)}</span><strong>${formatAnalyticsNumber(value)}</strong></div>`
    ).join('');

    const trivia = data.trivia;
    document.getElementById('analyticsTrivia').innerHTML = `
      <div class="analytics-row"><span>Questions asked</span><strong>${formatAnalyticsNumber(trivia.questionsAsked)}</strong></div>
      <p class="analytics-muted">Question counts start when tracking was enabled.</p>
      ${trivia.winners.length ? trivia.winners.map((winner) => `
        <div class="analytics-row"><span>${escapeHtml(winner.displayName)}</span><strong>${formatAnalyticsNumber(winner.wins)} ${winner.wins === 1 ? 'win' : 'wins'}</strong></div>
      `).join('') : '<p class="analytics-muted">No trivia wins in this range.</p>'}
    `;

    document.getElementById('analyticsMembers').innerHTML = data.topMembers.length
      ? data.topMembers.map((member) => `<div class="analytics-row"><span>${escapeHtml(member.displayName || member.username || member.userID)}</span><strong>${formatAnalyticsNumber(member.actions)} actions</strong></div>`).join('')
      : '<p class="analytics-muted">No member activity in this range.</p>';

    document.getElementById('analyticsRecent').innerHTML = data.recent.length
      ? data.recent.slice(0, 10).map((entry) => {
          const date = new Date(entry.createdAt * 1000).toLocaleString();
          const amount = entry.amount ? ` · ⚡${formatAnalyticsNumber(entry.amount)}` : '';
          return `<div class="analytics-event"><strong>${escapeHtml(analyticsLabel(entry.label))}${amount}</strong><small>${escapeHtml(entry.displayName || entry.userID || 'System')} · ${escapeHtml(date)}</small></div>`;
        }).join('')
      : '<p class="analytics-muted">No recent activity in this range.</p>';

    const raffles = data.raffles || [];
    const currentRaffles = raffles.filter((raffle) => raffle.status !== 'completed');
    const completedRaffles = raffles.filter((raffle) => raffle.status === 'completed');
    const renderRaffle = (raffle) => {
      const status = raffle.status === 'live' ? 'Live' : raffle.status === 'ending' ? 'Ending' : 'Completed';
      const sellThrough = `${Number(raffle.sellThrough || 0).toFixed(1)}%`;
      const revenueLabel = raffle.ticketCostItemName ? 'Items collected' : 'Estimated Volt revenue';
      const revenueValue = raffle.ticketCostItemName
        ? `${formatAnalyticsNumber(raffle.revenue)} × ${escapeHtml(raffle.ticketCostItemName)}`
        : `⚡${formatAnalyticsNumber(raffle.revenue)}`;
      const date = new Date(raffle.completedAt ?? raffle.endTime).toLocaleDateString();
      const dateLabel = raffle.completedAt != null ? 'Completed' : 'Scheduled end';
      return `<article class="analytics-raffle">
        <div class="analytics-raffle-heading">
          <strong>${escapeHtml(raffle.name)}</strong>
          <span class="analytics-raffle-status analytics-raffle-status-${escapeHtml(raffle.status)}">${escapeHtml(status)}</span>
        </div>
        <p class="analytics-muted analytics-raffle-meta">${escapeHtml(dateLabel)} ${escapeHtml(date)} · Prize: ${escapeHtml(raffle.prize)}</p>
        <div class="analytics-raffle-grid">
          <div><span>Tickets sold</span><strong>${formatAnalyticsNumber(raffle.ticketsSold)}</strong></div>
          <div><span>Unique buyers</span><strong>${formatAnalyticsNumber(raffle.uniqueBuyers)}</strong></div>
          <div><span>${revenueLabel}</span><strong>${revenueValue}</strong></div>
          <div><span>Sell-through</span><strong>${escapeHtml(sellThrough)}</strong></div>
          <div><span>Milestone bonus tickets</span><strong>${formatAnalyticsNumber(raffle.bonusTickets)}</strong></div>
          ${raffle.drawEntries == null ? '' : `
            <div><span>Draw entries</span><strong>${formatAnalyticsNumber(raffle.drawEntries)}</strong></div>
            <div><span>Draw participants</span><strong>${formatAnalyticsNumber(raffle.drawParticipants)}</strong></div>
            <div><span>Winning tickets</span><strong>${formatAnalyticsNumber(raffle.winnersDrawn)}</strong></div>
          `}
        </div>
      </article>`;
    };
    document.getElementById('analyticsRaffles').innerHTML = currentRaffles.map(renderRaffle).join('')
      || '<p class="analytics-muted">No raffles currently running.</p>';
    document.getElementById('analyticsRaffleHistoryLabel').textContent =
      `Completed raffles (${formatAnalyticsNumber(completedRaffles.length)})`;
    document.getElementById('analyticsRaffleHistory').innerHTML = completedRaffles.map(renderRaffle).join('')
      || '<p class="analytics-muted">No completed raffles yet.</p>';

    analyticsSourceChart?.destroy();
    const sourceContext = document.getElementById('analyticsSourceChart');
    renderAnalyticsInsights(data.trends);
    analyticsSourceChart = new Chart(sourceContext, {
      type: 'doughnut',
      data: {
        labels: data.rewardSources.map((entry) => analyticsLabel(entry.source)),
        datasets: [{ data: data.rewardSources.map((entry) => entry.amount), backgroundColor: ['#2dd4bf', '#60a5fa', '#a78bfa', '#f59e0b', '#f472b6', '#34d399', '#fb7185'] }],
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: '#e5e7eb' } } } },
    });

    loading.style.display = 'none';
    content.style.display = 'block';
  } catch (error) {
    console.error('Failed to load admin analytics:', error);
    loading.textContent = error.message || 'Analytics could not be loaded.';
    content.style.display = 'none';
  }
}

async function loadMyStats() {
  const loading = document.getElementById('myStatsLoading');
  const content = document.getElementById('myStatsContent');
  if (!loading || !content) return;

  loading.style.display = 'block';
  loading.textContent = 'Loading your stats…';
  content.style.display = 'none';

  try {
    const response = await fetch('/api/analytics/me', { headers: getAuthHeaders() });
    if (!response.ok) throw new Error('Failed to load your stats.');
    const data = await response.json();
    showAnalyticsTrackingStart('myStatsTrackingStart', data.collectionStartedAt);

    const stats = [
      ['Total balance', data.balance.total, `${formatAnalyticsNumber(data.balance.wallet)} Volts`],
      ['Earned', data.summary.earned, 'Total earnings'],
      ['Earned (30 days)', data.summary.earned30, 'Last 30 days'],
      ['Spent', data.summary.spent, 'Total spending'],
      ['Spent (30 days)', data.summary.spent30, 'Last 30 days'],
      ['Transferred', data.summary.transferred, 'Sent to members'],
      ['Items redeemed', data.summary.redemptions, 'Total redemptions', true],
      ['Shop items purchased', data.summary.purchases, 'Total purchases'],
    ];
    renderAnalyticsStats('myStatsSummary', stats, data.redemptionItems || []);

    const xp = data.progression;
    const progressionElement = document.getElementById('myStatsProgression');
    if (progressionElement && xp) {
      progressionElement.innerHTML = `
        <div class="progression-heading"><strong>Level ${xp.level} · ${escapeHtml(xp.title)}</strong><span>${formatAnalyticsNumber(xp.lifetimeXP)} XP</span></div>
        <div class="xp-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${xp.progressPercent}"><span style="width:${Math.max(0, Math.min(100, Number(xp.progressPercent)))}%"></span></div>
        <div class="progression-meta"><span>${formatAnalyticsNumber(xp.xpRemaining)} XP to level ${xp.level + 1}</span><span>${xp.activity.currentStreak} day streak · best ${xp.activity.longestStreak}</span></div>
        <div class="progression-consistency"><span>Week ${xp.activity.weekActiveDays}/${xp.activity.weeklyGoal}</span><span>Month ${xp.activity.monthActiveDays}/${xp.activity.monthlyGoal}</span><span>${xp.nextMilestone ? `Next title: ${escapeHtml(xp.nextMilestone.title)} (L${xp.nextMilestone.level})` : 'Highest title reached'}</span></div>
      `;
    }
    const xpSources = document.getElementById('myStatsXpSources');
    if (xpSources) {
      xpSources.innerHTML = xp?.breakdown?.length
        ? xp.breakdown.map((source) => `<div class="analytics-row"><span>${escapeHtml(analyticsLabel(source.source))}</span><strong>${formatAnalyticsNumber(source.xp)} XP</strong></div>`).join('')
        : '<p class="analytics-muted">No XP has been earned yet.</p>';
    }
    const xpRecent = document.getElementById('myStatsXpRecent');
    if (xpRecent) {
      xpRecent.innerHTML = xp?.recent?.length
        ? xp.recent.map((entry) => `<div class="analytics-event"><strong>${escapeHtml(analyticsLabel(entry.source))} · ${entry.amount > 0 ? '+' : ''}${formatAnalyticsNumber(entry.amount)} XP</strong><small>${escapeHtml(new Date(entry.activityAt * 1000).toLocaleString())}</small></div>`).join('')
        : '<p class="analytics-muted">No recent XP activity.</p>';
    }

    document.getElementById('myStatsSources').innerHTML = data.rewardSources.length
      ? data.rewardSources.map((source) => `<div class="analytics-row"><span>${escapeHtml(analyticsLabel(source.source))}</span><strong>⚡${formatAnalyticsNumber(source.amount)}</strong></div>`).join('')
      : '<p class="analytics-muted">No earning sources are available yet.</p>';

    const questStats = [
      ['Completed (30 days)', data.quests.last30],
      ['Completed (all time)', data.quests.allTime],
      ['Monthly average', data.quests.monthlyAverage],
      ['Calls attended', data.quests.callsAttended],
    ];
    document.getElementById('myStatsQuests').innerHTML = questStats.map(([label, value]) =>
      `<div class="analytics-row"><span>${escapeHtml(label)}</span><strong>${formatAnalyticsNumber(value)}</strong></div>`
    ).join('');

    document.getElementById('myStatsRecent').innerHTML = data.recent.length
      ? data.recent.map((entry) => {
          const date = new Date(entry.createdAt * 1000).toLocaleString();
          const amount = entry.amount ? ` · ⚡${formatAnalyticsNumber(entry.amount)}` : '';
          return `<div class="analytics-event"><strong>${escapeHtml(analyticsLabel(entry.label))}${amount}</strong><small>${escapeHtml(date)}</small></div>`;
        }).join('')
      : '<p class="analytics-muted">No personal activity has been recorded yet.</p>';

    loading.style.display = 'none';
    content.style.display = 'block';
  } catch (error) {
    console.error('Failed to load personal analytics:', error);
    loading.textContent = 'Your stats could not be loaded.';
    content.style.display = 'none';
  }
}

async function loadAdminPage() {
  const token = localStorage.getItem('token');
  const submissionsList = document.getElementById('adminSubmissionsList');
  const usersList = document.getElementById('adminUserList');
  const emptyState = document.getElementById('adminSubmissionsEmpty');

  if (!token || !submissionsList || !usersList) return;

  submissionsList.innerHTML = '';
  usersList.innerHTML = '';
  if (emptyState) emptyState.style.display = 'none';

  try {
    const [subRes, userRes] = await Promise.all([
      fetch('/api/admin/submissions', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      fetch('/api/admin/users', {
        headers: { Authorization: `Bearer ${token}` },
      }),
    ]);

    if (!subRes.ok || !userRes.ok) {
      throw new Error('Failed to load admin data.');
    }

    const submissions = await subRes.json();
    const users = await userRes.json();

    if (!Array.isArray(submissions) || submissions.length === 0) {
      if (emptyState) emptyState.style.display = 'block';
    } else {
      const grouped = submissions.reduce((acc, submission) => {
        const key = submission.userID;
        if (!acc[key]) {
          acc[key] = {
            userID: submission.userID,
            username: submission.username,
            items: [],
          };
        }
        acc[key].items.push(submission);
        return acc;
      }, {});

      Object.values(grouped).forEach((group) => {
        const groupContainer = document.createElement('div');
        groupContainer.className = 'admin-item';

        const header = document.createElement('div');
        header.style.display = 'flex';
        header.style.alignItems = 'center';
        header.style.justifyContent = 'space-between';
        header.style.width = '100%';

        const userLabel = group.username ? group.username : group.userID;
        const title = document.createElement('p');
        title.textContent = `${userLabel} (${group.items.length})`;
        title.style.margin = '0';

        const toggle = document.createElement('button');
        toggle.className = 'btn text-sm font-bold';
        toggle.textContent = 'VIEW QUESTS';
        toggle.style.height = '20px';
        toggle.style.width = '120px';
        toggle.style.lineHeight = '20px';
        toggle.style.padding = '0 6px';

        header.appendChild(title);
        header.appendChild(toggle);

        const list = document.createElement('div');
        list.style.display = 'none';
        list.style.marginTop = '6px';

        group.items.forEach((submission) => {
          const item = document.createElement('div');
          item.className = 'admin-item';

          const questTitle = document.createElement('p');
          questTitle.textContent = `Quest: ${submission.title}`;

          const desc = document.createElement('p');
          desc.textContent = `Desc: ${submission.description}`;

          const when = document.createElement('p');
          const time = submission.created_at
            ? new Date(submission.created_at * 1000).toLocaleString()
            : 'Unknown time';
          when.textContent = `Submitted: ${time}`;

          item.appendChild(questTitle);
          item.appendChild(desc);
          item.appendChild(when);

          if (submission.image_url) {
            const link = document.createElement('a');
            link.href = submission.image_url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = 'View Image';
            item.appendChild(link);
          }

          item.addEventListener('click', (event) => {
            if (event.target && event.target.tagName === 'A') return;
            showSubmissionRewardModal(submission);
          });

          list.appendChild(item);
        });

        toggle.addEventListener('click', (event) => {
          event.stopPropagation();
          const isOpen = list.style.display === 'block';
          list.style.display = isOpen ? 'none' : 'block';
          toggle.textContent = isOpen ? 'VIEW QUESTS' : 'HIDE QUESTS';
        });

        groupContainer.appendChild(header);
        groupContainer.appendChild(list);
        submissionsList.appendChild(groupContainer);
      });
    }

    if (!Array.isArray(users) || users.length === 0) {
      const emptyUsers = document.createElement('div');
      emptyUsers.className = 'admin-item';
      emptyUsers.textContent = 'No users found.';
      usersList.appendChild(emptyUsers);
    } else {
      users.forEach((user) => {
        const item = document.createElement('div');
        item.className = 'admin-item';
        item.style.cursor = 'pointer';
        item.textContent = user.username || user.userID;
        item.addEventListener('click', () => {
          fetchUserInventory(user.userID);
        });
        usersList.appendChild(item);
      });
    }
  } catch (error) {
    console.error('❌ Failed to load admin dashboard:', error);
    submissionsList.innerHTML = '<div class="admin-item">Failed to load submissions.</div>';
    usersList.innerHTML = '<div class="admin-item">Failed to load users.</div>';
  }
}

async function loadAdminXSubmissions() {
  const token = localStorage.getItem('token');
  const list = document.getElementById('adminXSubmissionsList');
  const emptyState = document.getElementById('adminXSubmissionsEmpty');
  if (!token || !list) return;

  list.innerHTML = '';
  if (emptyState) emptyState.style.display = 'none';

  try {
    const response = await fetch('/api/admin/x-submissions', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error('Failed to load X quest submissions.');
    const submissions = await response.json();

    if (!Array.isArray(submissions) || !submissions.length) {
      if (emptyState) emptyState.style.display = 'block';
      return;
    }

    const grouped = submissions.reduce((groups, submission) => {
      if (!groups[submission.userID]) {
        groups[submission.userID] = {
          userID: submission.userID,
          username: submission.username,
          items: [],
        };
      }
      groups[submission.userID].items.push(submission);
      return groups;
    }, {});

    Object.values(grouped).forEach((group) => {
      const container = document.createElement('div');
      container.className = 'admin-item';

      const header = document.createElement('div');
      header.className = 'admin-actions';
      const title = document.createElement('p');
      title.textContent = `${group.username || group.userID} — ${group.items.length} pending`;
      const reviewButton = document.createElement('button');
      reviewButton.className = 'btn';
      reviewButton.textContent = 'Review & Complete';
      reviewButton.addEventListener('click', () => showXQuestCompletionModal(group));
      header.append(title, reviewButton);

      const links = document.createElement('div');
      group.items.forEach((submission) => {
        const row = document.createElement('p');
        const link = document.createElement('a');
        link.href = submission.tweet_url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = `${submission.action}: ${submission.tweet_url}`;
        row.appendChild(link);
        links.appendChild(row);
      });

      container.append(header, links);
      list.appendChild(container);
    });
  } catch (error) {
    console.error('❌ Failed to load X quest submissions:', error);
    list.innerHTML = '<div class="admin-item">Failed to load X quest submissions.</div>';
  }
}

function showXQuestCompletionModal(group) {
  document.getElementById('xQuestCompletionModal')?.remove();

  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = 'xQuestCompletionModal';
  const modal = document.createElement('div');
  modal.className = 'modal-box';

  const heading = document.createElement('h2');
  heading.textContent = 'Complete X Quests';
  const user = document.createElement('p');
  user.textContent = `${group.username || group.userID} — ${group.items.length} pending`;
  const submissions = document.createElement('div');
  submissions.className = 'admin-list';

  group.items.forEach((submission, index) => {
    const item = document.createElement('div');
    item.className = 'admin-item';
    const action = document.createElement('p');
    action.textContent = `${index + 1}. ${submission.action}`;
    const link = document.createElement('a');
    link.href = submission.tweet_url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = submission.tweet_url;
    item.append(action, link);
    submissions.appendChild(item);
  });

  const rewardLabel = document.createElement('label');
  rewardLabel.htmlFor = 'xQuestTotalRewardInput';
  rewardLabel.textContent = 'Total Volts to award';
  const rewardInput = document.createElement('input');
  rewardInput.id = 'xQuestTotalRewardInput';
  rewardInput.type = 'number';
  rewardInput.min = '0';
  rewardInput.step = '1';
  rewardInput.placeholder = 'Total Volts';

  const buttons = document.createElement('div');
  buttons.className = 'modal-buttons';
  const confirm = document.createElement('button');
  confirm.className = 'confirm-button';
  confirm.textContent = 'Complete All';
  const cancel = document.createElement('button');
  cancel.className = 'cancel-button';
  cancel.textContent = 'Cancel';
  buttons.append(confirm, cancel);
  modal.append(heading, user, submissions, rewardLabel, rewardInput, buttons);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);

  cancel.addEventListener('click', () => overlay.remove());
  confirm.addEventListener('click', async () => {
    const totalReward = Number(rewardInput.value);
    if (!Number.isInteger(totalReward) || totalReward < 0) {
      showConfirmationPopup('❌ Enter a valid whole-number Volt amount.');
      return;
    }

    confirm.disabled = true;
    const token = localStorage.getItem('token');
    const result = await adminActionRequest(
      `/api/admin/x-submissions/${encodeURIComponent(group.userID)}/complete`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ totalReward }),
      }
    );
    confirm.disabled = false;
    if (result.ok) {
      overlay.remove();
      loadAdminXSubmissions();
    }
  });
}

function confirmTwice(message, onConfirm) {
  customConfirm(message, () => {
    customConfirm('Are you REALLY sure?', onConfirm);
  });
}

async function adminActionRequest(url, options) {
  try {
    const response = await fetch(url, options);
    let payload = {};
    try { payload = await response.json(); } catch (e) {}
    if (!response.ok) {
      showConfirmationPopup(`❌ ${payload.message || 'Request failed.'}`);
      return { ok: false, payload };
    }
    showConfirmationPopup(`✅ ${payload.message || 'Updated.'}`);
    return { ok: true, payload };
  } catch (error) {
    console.error('❌ Admin action failed:', error);
    showConfirmationPopup('❌ Request failed.');
    return { ok: false, payload: {} };
  }
}

function initAdminToggles() {
  document.querySelectorAll('.admin-toggle').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetId = btn.getAttribute('data-target');
      if (!targetId) return;
      const activePanel = getActiveAdminPanelId();
      if (activePanel === targetId && document.getElementById(targetId)?.style.display === 'block') {
        await openAdminSection(DEFAULT_ADMIN_PANEL);
        return;
      }
      await openAdminSection(targetId);
    });
  });
}

async function loadAdminUsers() {
  const token = localStorage.getItem('token');
  const usersList = document.getElementById('adminUserList');
  const searchInput = document.getElementById('adminUserSearch');
  if (!token || !usersList) return;
  usersList.innerHTML = '';
  try {
    const res = await fetch('/api/admin/users', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('Failed to load users.');
    const users = await res.json();
    if (!users.length) {
      usersList.innerHTML = '<div class="admin-item">No users found.</div>';
      return;
    }

    usersList.dataset.rawHolderList = buildAdminHolderRawList(users);

    users.forEach((user) => {
      const item = document.createElement('div');
      item.className = 'admin-item admin-user-item';
      item.style.cursor = 'pointer';

      const profileName = user.userTag || user.username || user.userID;
      const profileRoutePath = buildUsernameRoutePath(user.username, user.userID);
      const profileHref = routeToPathname('userProfileSection', profileRoutePath);
      const xHandle = String(user.twitterHandle || '').trim().replace(/^@+/, '');
      const linkedWallets = Array.isArray(user.wallets) ? user.wallets : [];
      const xProfileUrl = xHandle ? `https://x.com/${encodeURIComponent(xHandle)}` : '';
      const xMetaHtml = xHandle
        ? `<a href="${xProfileUrl}" target="_blank" rel="noopener noreferrer" class="admin-user-x-link">@${escapeHtml(xHandle)}</a>`
        : escapeHtml('No linked X');
      const walletText = user.walletAddress
        ? (linkedWallets.length > 1 ? `${user.walletAddress} (+${linkedWallets.length - 1} more)` : user.walletAddress)
        : 'No linked wallet';
      item.dataset.searchIndex = [
        profileName,
        user.username,
        user.userID,
        xHandle,
        user.walletAddress,
        ...linkedWallets.map((wallet) => wallet.walletAddress),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      item.innerHTML = `
        <div class="admin-user-row">
          <div class="admin-user-details">
            <div class="admin-user-name">${escapeHtml(profileName)}</div>
            <div class="admin-user-meta"><strong>Volt:</strong> <a href="${escapeHtml(profileHref)}" class="admin-user-profile-link">${escapeHtml(profileHref)}</a></div>
            <div class="admin-user-meta"><strong>X:</strong> ${xMetaHtml}</div>
            <div class="admin-user-wallet"><strong>Wallet:</strong> <span class="wallet-address-preserve-case">${escapeHtml(walletText)}</span></div>
          </div>
          <div class="admin-user-actions"></div>
        </div>
      `;

      const xLink = item.querySelector('.admin-user-x-link');
      if (xLink) {
        xLink.addEventListener('click', (event) => {
          event.stopPropagation();
        });
      }

      const profileLink = item.querySelector('.admin-user-profile-link');
      if (profileLink) {
        profileLink.addEventListener('click', async (event) => {
          event.preventDefault();
          event.stopPropagation();
          await fetchUserHoldingsByProfileRoute(profileRoutePath);
          showSection('userProfileSection', { profileRoutePath });
        });
      }

      const actions = item.querySelector('.admin-user-actions');
      if (actions && user.walletAddress) {
        const copyButton = document.createElement('button');
        copyButton.type = 'button';
        copyButton.className = 'admin-copy-wallet-button';
        copyButton.textContent = 'Copy Wallet';
        copyButton.addEventListener('click', async (event) => {
          event.stopPropagation();
          try {
            await navigator.clipboard.writeText(user.walletAddress);
            showConfirmationPopup(`✅ Copied wallet for ${profileName}`);
          } catch (error) {
            console.error('❌ Failed to copy wallet address:', error);
            showConfirmationPopup('❌ Failed to copy wallet address.');
          }
        });
        actions.appendChild(copyButton);
      }

      item.addEventListener('click', () => {
        currentProfileUserId = user.userID;
        currentProfileUsername = profileName;
        fetchUserInventory(user.userID);
        showSection('inventorySection');
      });
      usersList.appendChild(item);
    });

    applyAdminUserSearchFilter(searchInput?.value || '');
  } catch (error) {
    console.error('❌ Failed to load users:', error);
    usersList.innerHTML = '<div class="admin-item">Failed to load users.</div>';
  }
}

function applyAdminUserSearchFilter(query) {
  const usersList = document.getElementById('adminUserList');
  if (!usersList) return;

  const normalizedQuery = String(query || '').trim().toLowerCase();
  const userItems = usersList.querySelectorAll('.admin-user-item');
  let visibleCount = 0;

  userItems.forEach((item) => {
    const isMatch = !normalizedQuery || (item.dataset.searchIndex || '').includes(normalizedQuery);
    item.style.display = isMatch ? 'block' : 'none';
    if (isMatch) visibleCount += 1;
  });

  let emptyState = document.getElementById('adminUserSearchEmpty');
  if (!visibleCount && userItems.length) {
    if (!emptyState) {
      emptyState = document.createElement('div');
      emptyState.id = 'adminUserSearchEmpty';
      emptyState.className = 'admin-item';
      emptyState.textContent = 'No users match that search.';
      usersList.appendChild(emptyState);
    }
    emptyState.style.display = 'block';
  } else if (emptyState) {
    emptyState.style.display = 'none';
  }
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

function buildAdminHolderRawList(users) {
  const lines = ['holder_name\twallet_address\ttwitter_account'];
  (users || [])
    .filter((user) => user?.walletAddress)
    .forEach((user) => {
      const holderName = user.userTag || user.username || user.twitterHandle || user.userID || 'Unknown';
      const twitterAccount = user.twitterHandle ? `@${user.twitterHandle}` : '';
      const walletAddresses = Array.isArray(user.wallets) && user.wallets.length
        ? user.wallets.map((wallet) => wallet.walletAddress).filter(Boolean)
        : [user.walletAddress];
      walletAddresses.forEach((walletAddress) => {
        lines.push(`${holderName}\t${walletAddress}\t${twitterAccount}`);
      });
    });
  return lines.join('\n');
}

function showAdminHolderRawModal(rawText) {
  const existing = document.getElementById('adminHolderRawModal');
  if (existing) existing.remove();

  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';
  modalOverlay.id = 'adminHolderRawModal';

  const modalBox = document.createElement('div');
  modalBox.className = 'modal-box admin-holder-raw-modal';
  modalBox.innerHTML = `
    <h2>Raw Holder List</h2>
    <textarea id="adminHolderRawText" class="admin-holder-raw-text" readonly></textarea>
    <div class="modal-buttons">
      <button class="confirm-button" id="adminHolderRawCopy">Copy Text</button>
      <button class="cancel-button" id="adminHolderRawClose">Close</button>
    </div>
  `;

  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  const textArea = document.getElementById('adminHolderRawText');
  if (textArea) textArea.value = rawText || 'holder_name\twallet_address\ttwitter_account';

  document.getElementById('adminHolderRawClose').addEventListener('click', () => modalOverlay.remove());
  document.getElementById('adminHolderRawCopy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(textArea?.value || '');
      showConfirmationPopup('✅ Copied raw holder list.');
    } catch (error) {
      console.error('❌ Failed to copy raw holder list:', error);
      showConfirmationPopup('❌ Failed to copy raw holder list.');
    }
  });
}

const adminShowHolderRawButton = document.getElementById('adminShowHolderRaw');
if (adminShowHolderRawButton) {
  adminShowHolderRawButton.addEventListener('click', () => {
    const usersList = document.getElementById('adminUserList');
    const rawText = usersList?.dataset?.rawHolderList || 'holder_name\twallet_address\ttwitter_account';
    showAdminHolderRawModal(rawText);
  });
}

const adminUserSearchInput = document.getElementById('adminUserSearch');
if (adminUserSearchInput) {
  adminUserSearchInput.addEventListener('input', (event) => {
    applyAdminUserSearchFilter(event.target.value);
  });
}

function buildEditModal(title, fields, onSubmit) {
  const existing = document.getElementById('adminEditModal');
  if (existing) existing.remove();

  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';
  modalOverlay.id = 'adminEditModal';

  const modalBox = document.createElement('div');
  modalBox.className = 'modal-box';
  modalBox.innerHTML = `<h2>${title}</h2>`;

  fields.forEach((field) => {
    const label = document.createElement('label');
    label.textContent = field.label;
    label.style.display = 'block';
    label.style.marginTop = '8px';
    modalBox.appendChild(label);

    let input;
    if (field.type === 'select') {
      input = document.createElement('select');
      (field.options || []).forEach((option) => {
        const opt = document.createElement('option');
        opt.value = option.value;
        opt.textContent = option.label;
        input.appendChild(opt);
      });
      input.value = field.value ?? '';
    } else {
      input = document.createElement('input');
      input.type = field.type || 'text';
      input.value = field.value ?? '';
      input.placeholder = field.label;
    }
    input.dataset.key = field.key;
    input.style.margin = '6px 0';
    input.style.width = '100%';
    input.style.padding = '6px';
    modalBox.appendChild(input);
  });

  const buttons = document.createElement('div');
  buttons.className = 'modal-buttons';
  buttons.innerHTML = `
    <button class="confirm-button" id="adminEditConfirm">Confirm</button>
    <button class="cancel-button" id="adminEditCancel">Cancel</button>
  `;
  modalBox.appendChild(buttons);
  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  document.getElementById('adminEditCancel').addEventListener('click', () => modalOverlay.remove());
  document.getElementById('adminEditConfirm').addEventListener('click', () => {
    const data = {};
    modalBox.querySelectorAll('input, select').forEach((input) => {
      data[input.dataset.key] = input.value;
    });
    confirmTwice('Are you sure you want to edit this?', async () => {
      await onSubmit(data);
      modalOverlay.remove();
    });
  });
}

function msToDays(ms) {
  return Math.max(0, Math.round((ms || 0) / (24 * 60 * 60 * 1000)));
}

function daysFromNow(days) {
  const value = Number(days);
  if (!Number.isFinite(value) || value <= 0) return Date.now() + 24 * 60 * 60 * 1000;
  return Date.now() + value * 24 * 60 * 60 * 1000;
}

function normalizeEndTime(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  // Treat small values as seconds-based timestamps.
  return num < 1e12 ? num * 1000 : num;
}

function durationFromNow(value, unit) {
  const amount = Number(value);
  const multipliers = {
    minutes: 60 * 1000,
    hours: 60 * 60 * 1000,
    days: 24 * 60 * 60 * 1000,
  };
  const multiplier = multipliers[unit] || multipliers.days;
  if (!Number.isFinite(amount) || amount <= 0) return Date.now() + multipliers.days;
  return Date.now() + amount * multiplier;
}

let adminShopItemsCache = null;
async function getAdminShopItems(token) {
  if (Array.isArray(adminShopItemsCache)) return adminShopItemsCache;
  try {
    const res = await fetch('/api/admin/shop-items', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('Failed to load shop items.');
    const items = await res.json();
    if (Array.isArray(items)) {
      adminShopItemsCache = items
        .map((item) => (typeof item === 'string' ? item : item?.name))
        .filter((item) => typeof item === 'string' && item.length);
    } else {
      adminShopItemsCache = [];
    }
    return adminShopItemsCache;
  } catch (error) {
    console.error('❌ Failed to load shop items:', error);
    adminShopItemsCache = [];
    return adminShopItemsCache;
  }
}

function buildPrizeDurationModal({ title, fields, durationValue, durationUnit, shopItems, onSubmit }) {
  const existing = document.getElementById('adminEditModal');
  if (existing) existing.remove();

  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';
  modalOverlay.id = 'adminEditModal';

  const modalBox = document.createElement('div');
  modalBox.className = 'modal-box';
  modalBox.innerHTML = `<h2>${title}</h2>`;

  fields.forEach((field) => {
    const label = document.createElement('label');
    label.textContent = field.label;
    label.style.display = 'block';
    label.style.marginTop = '8px';
    modalBox.appendChild(label);

    if (field.type === 'prize') {
      const listId = `adminShopItems-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const input = document.createElement('input');
      input.type = 'text';
      input.value = field.value ?? '';
      input.placeholder = field.placeholder || field.label;
      input.dataset.key = field.key;
      input.style.margin = '6px 0';
      input.style.width = '100%';
      input.style.padding = '6px';
      input.setAttribute('list', listId);
      modalBox.appendChild(input);

      const datalist = document.createElement('datalist');
      datalist.id = listId;
      (shopItems || []).forEach((item) => {
        const option = document.createElement('option');
        option.value = item;
        datalist.appendChild(option);
      });
      modalBox.appendChild(datalist);
      return;
    }

    const input = document.createElement('input');
    input.type = 'text';
    input.value = field.value ?? '';
    input.placeholder = field.label;
    input.dataset.key = field.key;
    input.style.margin = '6px 0';
    input.style.width = '100%';
    input.style.padding = '6px';
    modalBox.appendChild(input);
  });

  const durationLabel = document.createElement('label');
  durationLabel.textContent = 'End Time';
  durationLabel.style.display = 'block';
  durationLabel.style.marginTop = '8px';
  modalBox.appendChild(durationLabel);

  const durationRow = document.createElement('div');
  durationRow.style.display = 'flex';
  durationRow.style.gap = '8px';
  durationRow.style.alignItems = 'center';

  const durationInput = document.createElement('input');
  durationInput.type = 'text';
  durationInput.value = durationValue ?? '';
  durationInput.placeholder = 'Duration';
  durationInput.dataset.key = 'end_time';
  durationInput.style.flex = '1';
  durationInput.style.margin = '6px 0';
  durationInput.style.padding = '6px';

  const durationSelect = document.createElement('select');
  durationSelect.dataset.key = 'end_time_unit';
  durationSelect.style.margin = '6px 0';
  durationSelect.style.padding = '6px';
  ['minutes', 'hours', 'days'].forEach((unit) => {
    const option = document.createElement('option');
    option.value = unit;
    option.textContent = unit;
    if (unit === (durationUnit || 'days')) option.selected = true;
    durationSelect.appendChild(option);
  });

  durationRow.appendChild(durationInput);
  durationRow.appendChild(durationSelect);
  modalBox.appendChild(durationRow);

  const buttons = document.createElement('div');
  buttons.className = 'modal-buttons';
  buttons.innerHTML = `
    <button class="confirm-button" id="adminEditConfirm">Confirm</button>
    <button class="cancel-button" id="adminEditCancel">Cancel</button>
  `;
  modalBox.appendChild(buttons);
  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  document.getElementById('adminEditCancel').addEventListener('click', () => modalOverlay.remove());
  document.getElementById('adminEditConfirm').addEventListener('click', () => {
    const data = {};
    modalBox.querySelectorAll('input').forEach((input) => {
      data[input.dataset.key] = input.value;
    });
    const unit = modalBox.querySelector('select[data-key="end_time_unit"]')?.value || 'days';
    confirmTwice('Are you sure you want to edit this?', async () => {
      await onSubmit(data, unit);
      modalOverlay.remove();
    });
  });
}

async function loadAdminGiveaways() {
  const token = localStorage.getItem('token');
  const list = document.getElementById('adminGiveawaysList');
  if (!token || !list) return;
  list.innerHTML = '';

  const createRow = document.createElement('div');
  createRow.className = 'admin-actions';
  const createBtn = document.createElement('button');
  createBtn.className = 'btn';
  createBtn.textContent = 'Create Giveaway';
  createRow.appendChild(createBtn);
  list.appendChild(createRow);
  createBtn.addEventListener('click', async () => {
    const shopItems = await getAdminShopItems(token);
    buildPrizeDurationModal({
      title: 'Create Giveaway',
      fields: [
        { key: 'giveaway_name', label: 'Name', value: '' },
        { key: 'prize', label: 'Prize (shop item or Volts)', value: '', type: 'prize', placeholder: 'Item name or Volt amount' },
        { key: 'winners', label: 'Winners', value: 1 },
        { key: 'repeat', label: 'Repeat (0/1)', value: 0 },
      ],
      durationValue: 1,
      durationUnit: 'days',
      shopItems,
      onSubmit: async (data, unit) => {
        const payload = {
          ...data,
          end_time: durationFromNow(data.end_time, unit),
        };
        const result = await adminActionRequest('/api/admin/giveaways/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        });
        if (result.ok) loadAdminGiveaways();
      },
    });
  });

  try {
    const res = await fetch('/api/admin/giveaways', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('Failed to load giveaways.');
    const items = (await res.json()).filter((g) => !g.end_time || g.end_time > Date.now());
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'admin-item';
      empty.textContent = 'No giveaways found.';
      list.appendChild(empty);
      return;
    }
    items.forEach((g) => {
      const item = document.createElement('div');
      item.className = 'admin-item';
      const end = g.end_time ? new Date(g.end_time).toLocaleString() : 'N/A';
      item.innerHTML = `<p><strong>${g.giveaway_name}</strong></p><p>Prize: ${g.prize} | Winners: ${g.winners}</p><p>Ends: ${end}</p>`;
      const actions = document.createElement('div');
      actions.className = 'modal-buttons';
      const editBtn = document.createElement('button');
      editBtn.className = 'confirm-button';
      editBtn.textContent = 'Edit';
      const startBox = document.createElement('div');
      startBox.className = 'admin-placeholder';
      startBox.textContent = 'Started';
      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'cancel-button';
      cancelBtn.textContent = 'Cancel';
      actions.appendChild(editBtn);
      actions.appendChild(startBox);
      actions.appendChild(cancelBtn);
      item.appendChild(actions);

      editBtn.addEventListener('click', async () => {
        const shopItems = await getAdminShopItems(token);
        buildPrizeDurationModal({
          title: 'Edit Giveaway',
          fields: [
            { key: 'giveaway_name', label: 'Name', value: g.giveaway_name },
            { key: 'prize', label: 'Prize (shop item or Volts)', value: g.prize, type: 'prize', placeholder: 'Item name or Volt amount' },
            { key: 'winners', label: 'Winners', value: g.winners },
            { key: 'repeat', label: 'Repeat (0/1)', value: g.repeat },
          ],
          durationValue: msToDays(g.end_time - Date.now()),
          durationUnit: 'days',
          shopItems,
          onSubmit: async (data, unit) => {
            const payload = {
              ...data,
              end_time: durationFromNow(data.end_time, unit),
            };
            const result = await adminActionRequest(`/api/admin/giveaways/${g.id}/update`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify(payload),
            });
            if (result.ok) loadAdminGiveaways();
          },
        });
      });
      cancelBtn.addEventListener('click', () => {
        confirmTwice('Cancel this giveaway?', async () => {
          const result = await adminActionRequest(`/api/admin/giveaways/${g.id}/stop`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          });
          if (result.ok) loadAdminGiveaways();
        });
      });

      list.appendChild(item);
    });
  } catch (error) {
    console.error('❌ Failed to load giveaways:', error);
    list.innerHTML = '<div class="admin-item">Failed to load giveaways.</div>';
  }
}

async function loadAdminTitleGiveaways() {
  const token = localStorage.getItem('token');
  const list = document.getElementById('adminTitleGiveawaysList');
  if (!token || !list) return;
  list.innerHTML = '';

  const createRow = document.createElement('div');
  createRow.className = 'admin-actions';
  const createBtn = document.createElement('button');
  createBtn.className = 'btn';
  createBtn.textContent = 'Create 9 Title Giveaways';
  createRow.appendChild(createBtn);
  list.appendChild(createRow);
  createBtn.addEventListener('click', async () => {
    const shopItems = await getAdminShopItems(token);
    buildPrizeDurationModal({
      title: 'Create 9 Discord Title Giveaways',
      fields: [
        { key: 'giveaway_name', label: 'Shared giveaway name', value: '' },
        { key: 'prize', label: 'Prize (shop item or Volts)', value: '', type: 'prize', placeholder: 'Item name or Volt amount' },
        { key: 'winners', label: 'Winners per title', value: 1 },
        { key: 'repeat', label: 'Additional rounds per title', value: 0 },
      ],
      durationValue: 1,
      durationUnit: 'days',
      shopItems,
      onSubmit: async (data, unit) => {
        const payload = {
          ...data,
          end_time: durationFromNow(data.end_time, unit),
        };
        const result = await adminActionRequest('/api/admin/title-giveaways/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        });
        if (result.ok || result.payload?.created?.length) loadAdminTitleGiveaways();
      },
    });
  });

  try {
    const res = await fetch('/api/admin/title-giveaways', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('Failed to load title giveaways.');
    const items = (await res.json()).filter((g) => g.is_completed !== 1 && (!g.end_time || g.end_time > Date.now()));
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'admin-item';
      empty.textContent = 'No title giveaways found.';
      list.appendChild(empty);
      return;
    }
    items.forEach((g) => {
      const item = document.createElement('div');
      item.className = 'admin-item';
      const end = g.end_time ? new Date(g.end_time).toLocaleString() : 'N/A';
      item.innerHTML = `<p><strong>${g.giveaway_name}</strong></p><p>Prize: ${g.prize} | Winners: ${g.winners}</p><p>Ends: ${end}</p>`;
      const actions = document.createElement('div');
      actions.className = 'modal-buttons';
      const editBtn = document.createElement('button');
      editBtn.className = 'confirm-button';
      editBtn.textContent = 'Edit';
      const startBox = document.createElement('div');
      startBox.className = 'admin-placeholder';
      startBox.textContent = 'Started';
      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'cancel-button';
      cancelBtn.textContent = 'Cancel';
      actions.appendChild(editBtn);
      actions.appendChild(startBox);
      actions.appendChild(cancelBtn);
      item.appendChild(actions);

      editBtn.addEventListener('click', async () => {
        const shopItems = await getAdminShopItems(token);
        buildPrizeDurationModal({
          title: 'Edit Title Giveaway',
          fields: [
            { key: 'giveaway_name', label: 'Name', value: g.giveaway_name },
            { key: 'prize', label: 'Prize (shop item or Volts)', value: g.prize, type: 'prize', placeholder: 'Item name or Volt amount' },
            { key: 'winners', label: 'Winners', value: g.winners },
            { key: 'repeat', label: 'Repeat (0/1)', value: g.repeat },
          ],
          durationValue: msToDays(g.end_time - Date.now()),
          durationUnit: 'days',
          shopItems,
          onSubmit: async (data, unit) => {
            const payload = {
              ...data,
              end_time: durationFromNow(data.end_time, unit),
            };
            const result = await adminActionRequest(`/api/admin/title-giveaways/${g.id}/update`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify(payload),
            });
            if (result.ok) loadAdminTitleGiveaways();
          },
        });
      });
      cancelBtn.addEventListener('click', () => {
        confirmTwice('Cancel this title giveaway?', async () => {
          const result = await adminActionRequest(`/api/admin/title-giveaways/${g.id}/stop`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          });
          if (result.ok) loadAdminTitleGiveaways();
        });
      });

      list.appendChild(item);
    });

  } catch (error) {
    console.error('❌ Failed to load title giveaways:', error);
    list.innerHTML = '<div class="admin-item">Failed to load title giveaways.</div>';
  }
}

async function loadAdminRaffles() {
  const token = localStorage.getItem('token');
  const list = document.getElementById('adminRafflesList');
  if (!token || !list) return;
  list.innerHTML = '';

  const createRow = document.createElement('div');
  createRow.className = 'admin-actions';
  const createBtn = document.createElement('button');
  createBtn.className = 'btn';
  createBtn.textContent = 'Create Raffle';
  createRow.appendChild(createBtn);
  list.appendChild(createRow);
  createBtn.addEventListener('click', async () => {
    const shopItems = await getAdminShopItems(token);
    buildPrizeDurationModal({
      title: 'Create Raffle',
      fields: [
        { key: 'name', label: 'Name', value: '' },
        { key: 'prize', label: 'Prize (shop item or Volts)', value: '', type: 'prize', placeholder: 'Item name or Volt amount' },
        { key: 'cost', label: 'Cost amount', value: 1 },
        { key: 'cost_item_name', label: 'Payment item (leave blank for Volts)', value: '', type: 'prize', placeholder: 'Item name' },
        { key: 'quantity', label: 'Quantity', value: 1 },
        { key: 'winners', label: 'Winners', value: 1 },
      ],
      durationValue: 1,
      durationUnit: 'days',
      shopItems,
      onSubmit: async (data, unit) => {
        const payload = {
          ...data,
          end_time: durationFromNow(data.end_time, unit),
        };
        const result = await adminActionRequest('/api/admin/raffles/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        });
        if (result.ok) loadAdminRaffles();
      },
    });
  });

  try {
    const res = await fetch('/api/admin/raffles', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('Failed to load raffles.');
    const items = (await res.json()).filter((r) => {
      const endTime = normalizeEndTime(r.end_time);
      return !endTime || endTime > Date.now();
    });
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'admin-item';
      empty.textContent = 'No raffles found.';
      list.appendChild(empty);
      return;
    }
    items.forEach((r) => {
      const item = document.createElement('div');
      item.className = 'admin-item';
      const normalizedEnd = normalizeEndTime(r.end_time);
      const end = normalizedEnd ? new Date(normalizedEnd).toLocaleString() : 'N/A';
      const raffleCost = r.cost_item_name ? `${r.cost} × ${r.cost_item_name}` : `⚡${r.cost}`;
      item.innerHTML = `<p><strong>${r.name}</strong></p><p>Prize: ${r.prize} | Cost: ${raffleCost} | Winners: ${r.winners}</p><p>Ends: ${end}</p>`;
      const actions = document.createElement('div');
      actions.className = 'modal-buttons';
      const editBtn = document.createElement('button');
      editBtn.className = 'confirm-button';
      editBtn.textContent = 'Edit';
      const startBox = document.createElement('div');
      startBox.className = 'admin-placeholder';
      startBox.textContent = 'Started';
      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'cancel-button';
      cancelBtn.textContent = 'Cancel';
      actions.appendChild(editBtn);
      actions.appendChild(startBox);
      actions.appendChild(cancelBtn);
      item.appendChild(actions);

      editBtn.addEventListener('click', async () => {
        const shopItems = await getAdminShopItems(token);
        buildPrizeDurationModal({
          title: 'Edit Raffle',
          fields: [
            { key: 'name', label: 'Name', value: r.name },
            { key: 'prize', label: 'Prize (shop item or Volts)', value: r.prize, type: 'prize', placeholder: 'Item name or Volt amount' },
            { key: 'cost', label: 'Cost amount', value: r.cost },
            { key: 'cost_item_name', label: 'Payment item (leave blank for Volts)', value: r.cost_item_name || '', type: 'prize', placeholder: 'Item name' },
            { key: 'quantity', label: 'Quantity', value: r.quantity },
            { key: 'winners', label: 'Winners', value: r.winners },
          ],
          durationValue: msToDays((normalizeEndTime(r.end_time) || Date.now()) - Date.now()),
          durationUnit: 'days',
          shopItems,
          onSubmit: async (data, unit) => {
            const payload = {
              ...data,
              end_time: durationFromNow(data.end_time, unit),
            };
            const result = await adminActionRequest(`/api/admin/raffles/${r.id}/update`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify(payload),
            });
            if (result.ok) loadAdminRaffles();
          },
        });
      });
      cancelBtn.addEventListener('click', () => {
        confirmTwice('Cancel this raffle?', async () => {
          const result = await adminActionRequest(`/api/admin/raffles/${r.id}/stop`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          });
          if (result.ok) loadAdminRaffles();
        });
      });

      list.appendChild(item);
    });
  } catch (error) {
    console.error('❌ Failed to load raffles:', error);
    list.innerHTML = '<div class="admin-item">Failed to load raffles.</div>';
  }
}

function formatCooldownLabel(value, unit) {
  if (!value || !unit) return 'None';
  const normalizedUnit = String(unit).replace(/s$/, '');
  const plural = Number(value) === 1 ? normalizedUnit : `${normalizedUnit}s`;
  return `${value} ${plural}`;
}

async function loadAdminJoblist() {
  const token = localStorage.getItem('token');
  const list = document.getElementById('adminJobList');
  if (!token || !list) return;
  list.innerHTML = '';
  try {
    const res = await fetch('/api/admin/joblist', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('Failed to load job list.');
    const items = await res.json();
    if (!items.length) {
      list.innerHTML = '<div class="admin-item">No quests found.</div>';
      return;
    }
    items.forEach((job) => {
      const item = document.createElement('div');
      item.className = 'admin-item';
      const cooldownLabel = formatCooldownLabel(job.cooldown_value, job.cooldown_unit);
      item.innerHTML = `<p><strong>#${job.jobID}</strong> ${job.description}</p><p>Cooldown: ${cooldownLabel}</p>`;
      const actions = document.createElement('div');
      actions.className = 'modal-buttons';
      const editBtn = document.createElement('button');
      editBtn.className = 'confirm-button';
      editBtn.textContent = 'Edit';
      const delBtn = document.createElement('button');
      delBtn.className = 'cancel-button';
      delBtn.textContent = 'Delete';
      actions.appendChild(editBtn);
      actions.appendChild(delBtn);
      item.appendChild(actions);

      editBtn.addEventListener('click', () => {
        buildEditModal('Edit Quest', [
          { key: 'description', label: 'Description', value: job.description },
          { key: 'cooldown_value', label: 'Cooldown Amount', value: job.cooldown_value ?? '', type: 'number' },
          {
            key: 'cooldown_unit',
            label: 'Cooldown Unit',
            value: job.cooldown_unit ?? '',
            type: 'select',
            options: [
              { label: 'None', value: '' },
              { label: 'Minute', value: 'minute' },
              { label: 'Hour', value: 'hour' },
              { label: 'Day', value: 'day' },
              { label: 'Month', value: 'month' },
            ],
          },
        ], async (data) => {
          if (data.cooldown_value && !data.cooldown_unit) {
            showStyledAlert('⚠️ Please choose a cooldown unit.', 3000);
            return;
          }
          if (data.cooldown_unit && !data.cooldown_value) {
            showStyledAlert('⚠️ Please enter a cooldown amount.', 3000);
            return;
          }
          if (data.cooldown_value) {
            const parsed = Number(data.cooldown_value);
            if (!Number.isFinite(parsed) || parsed <= 0) {
              showStyledAlert('⚠️ Cooldown must be a positive number.', 3000);
              return;
            }
          }
          const result = await adminActionRequest(`/api/admin/joblist/${job.jobID}/update`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              description: data.description,
              cooldown_value: data.cooldown_value ? Math.floor(Number(data.cooldown_value)) : null,
              cooldown_unit: data.cooldown_unit || null,
            }),
          });
          if (result.ok) loadAdminJoblist();
        });
      });
      delBtn.addEventListener('click', () => {
        confirmTwice('Delete this quest?', async () => {
          const result = await adminActionRequest(`/api/admin/joblist/${job.jobID}/delete`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          });
          if (result.ok) loadAdminJoblist();
        });
      });

      list.appendChild(item);
    });
  } catch (error) {
    console.error('❌ Failed to load job list:', error);
    list.innerHTML = '<div class="admin-item">Failed to load job list.</div>';
  }
}

async function loadAdminRedemptions() {
  const token = localStorage.getItem('token');
  const list = document.getElementById('adminRedemptionsList');
  if (!token || !list) return;
  list.innerHTML = '';
  try {
    const res = await fetch('/api/admin/redemptions', { headers: { Authorization: `Bearer ${token}` } });
    const rows = await res.json();
    if (!res.ok) {
      throw new Error(rows?.message || 'Failed to load redemptions.');
    }
    if (!Array.isArray(rows) || rows.length === 0) {
      list.innerHTML = '<div class="admin-item">No redemptions found.</div>';
      return;
    }

    rows.forEach((row) => {
      const item = document.createElement('div');
      item.className = 'admin-item';
      const walletAddress = row.wallet_address || '';
      if (walletAddress) {
        item.classList.add('admin-redemption-copyable');
        item.title = 'Click to copy wallet address';
      }
      const when = row.created_at ? new Date(row.created_at * 1000).toLocaleString() : 'Unknown time';
      const who = row.user_tag ? `${row.user_tag} (${row.userID})` : row.userID;
      const channelLabel = row.channel_name || 'Unknown Channel';
      const channelId = row.channel_id || 'unknown';
      const inventoryLine = (row.inventory_before !== null && row.inventory_after !== null)
        ? `${row.item_name} ${row.inventory_before} -> ${row.inventory_after}`
        : `${row.item_name} -> ${row.inventory_after ?? 'unknown'}`;
      const commandText = row.command_text ? row.command_text : 'N/A';
      const messageLink = row.message_link
        ? `<a href="${row.message_link}" target="_blank" class="link">Message Link</a>`
        : 'No message link';

      item.innerHTML = `
        <div><strong>Who:</strong> ${who}</div>
        <div><strong>What:</strong> ${row.item_name}</div>
        <div><strong>Where:</strong> ${row.source === 'discord' ? `Discord in ${channelLabel}` : 'Web UI Inventory'}</div>
        <div><strong>Channel ID:</strong> ${channelId}</div>
        <div><strong>When:</strong> ${when}</div>
        <div><strong>Solana Wallet:</strong> <span class="wallet-address-preserve-case">${walletAddress || 'N/A'}</span></div>
        <div><strong>Inventory:</strong> ${inventoryLine}</div>
        <div><strong>Command:</strong> ${commandText}</div>
        <div><strong>Message:</strong> ${messageLink}</div>
      `;
      if (walletAddress) {
        item.addEventListener('click', async (event) => {
          if (event.target.closest('a')) return;
          try {
            await navigator.clipboard.writeText(walletAddress);
            showConfirmationPopup('✅ Wallet address copied.');
          } catch (copyError) {
            console.error('Failed to copy wallet address:', copyError);
            showConfirmationPopup('❌ Failed to copy wallet address.');
          }
        });
      }
      list.appendChild(item);
    });
  } catch (error) {
    console.error('❌ Failed to load redemptions:', error);
    list.innerHTML = '<div class="admin-item">Failed to load redemptions.</div>';
  }
}

async function loadAdminUnclaimedItems() {
  const token = localStorage.getItem('token');
  const list = document.getElementById('adminUnclaimedItemsList');
  if (!token || !list) return;
  const openItems = new Set(
    Array.from(list.querySelectorAll('details[open][data-item-name]'))
      .map((details) => details.dataset.itemName)
      .filter(Boolean)
  );
  list.innerHTML = '';

  try {
    const res = await fetch('/api/admin/unclaimed-items', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const items = await res.json();

    if (!res.ok) {
      throw new Error(items?.message || 'Failed to load unclaimed items.');
    }

    if (!Array.isArray(items) || items.length === 0) {
      list.innerHTML = '<div class="admin-item">No unclaimed items found.</div>';
      return;
    }

    items.forEach((item) => {
      const details = document.createElement('details');
      details.className = 'admin-item';
      details.dataset.itemName = item.name || '';
      if (openItems.has(details.dataset.itemName)) {
        details.open = true;
      }

      const summary = document.createElement('summary');
      const holderCount = Number(item.holderCount) || 0;
      const totalQuantity = Number(item.totalQuantity) || 0;
      summary.textContent = `${item.name}: ${totalQuantity} in inventory | ${holderCount} user${holderCount === 1 ? '' : 's'}`;
      details.appendChild(summary);

      const holders = Array.isArray(item.holders) ? item.holders : [];
      const holdersWrap = document.createElement('div');
      holdersWrap.style.marginTop = '10px';
      holdersWrap.style.display = 'grid';
      holdersWrap.style.gap = '8px';

      if (!holders.length) {
        const empty = document.createElement('div');
        empty.className = 'admin-item';
        empty.textContent = 'No users have this item.';
        holdersWrap.appendChild(empty);
      } else {
        holders.forEach((holder) => {
          const holderRow = document.createElement('div');
          holderRow.className = 'admin-item';
          const who = holder.userTag
            ? `${holder.userTag} (${holder.userID})`
            : holder.userID;
          holderRow.innerHTML = `
            <div><strong>User:</strong> ${escapeHtml(who)}</div>
            <div><strong>Qty:</strong> ${escapeHtml(holder.quantity ?? 0)}</div>
          `;
          holdersWrap.appendChild(holderRow);
        });
      }

      details.appendChild(holdersWrap);
      list.appendChild(details);
    });
  } catch (error) {
    console.error('❌ Failed to load unclaimed items:', error);
    list.innerHTML = '<div class="admin-item">Failed to load unclaimed items.</div>';
  }
}

async function loadAdminCallAttendance() {
  const token = localStorage.getItem('token');
  const list = document.getElementById('adminCallAttendanceList');
  if (!token || !list) return;

  list.innerHTML = '';

  try {
    const res = await fetch('/api/admin/call-attendance', {
      headers: { Authorization: `Bearer ${token}` },
    });
    const rows = await res.json();

    if (!res.ok) {
      throw new Error(rows?.message || 'Failed to load call attendance.');
    }

    if (!Array.isArray(rows) || rows.length === 0) {
      list.innerHTML = '<div class="admin-item">No call attendance records found.</div>';
      return;
    }

    const callsByStart = rows.reduce((acc, row) => {
      const callKey = String(row.meeting_started_at || 'unknown');
      if (!acc[callKey]) {
        acc[callKey] = {
          meeting_started_at: row.meeting_started_at,
          attendees: [],
        };
      }
      acc[callKey].attendees.push(row);
      return acc;
    }, {});

    Object.values(callsByStart)
      .sort((left, right) => Number(right.meeting_started_at || 0) - Number(left.meeting_started_at || 0))
      .forEach((callGroup) => {
        const item = document.createElement('details');
        item.className = 'admin-item';

        const meetingStarted = callGroup.meeting_started_at
          ? new Date(callGroup.meeting_started_at * 1000).toLocaleString()
          : 'Unknown call date';

        const summary = document.createElement('summary');
        summary.textContent = `${meetingStarted} | ${callGroup.attendees.length} attendee${callGroup.attendees.length === 1 ? '' : 's'}`;
        item.appendChild(summary);

        const attendeesWrap = document.createElement('div');
        attendeesWrap.style.marginTop = '10px';
        attendeesWrap.style.display = 'grid';
        attendeesWrap.style.gap = '8px';

        callGroup.attendees.forEach((row) => {
          const who = row.username
            ? `${row.username} (${row.userID})`
            : row.userID;
          const rewardedAt = row.rewarded_at
            ? new Date(row.rewarded_at * 1000).toLocaleString()
            : 'Unknown';

          const attendeeItem = document.createElement('div');
          attendeeItem.className = 'admin-item';
          attendeeItem.innerHTML = `
            <div><strong>User:</strong> ${escapeHtml(who)}</div>
            <div><strong>Rewarded At:</strong> ${escapeHtml(rewardedAt)}</div>
            <div><strong>Minutes Attended:</strong> ${escapeHtml(row.minutes_attended ?? 'N/A')}</div>
            <div><strong>Reward Amount:</strong> ${escapeHtml(row.reward_amount ?? 'N/A')}</div>
          `;
          attendeesWrap.appendChild(attendeeItem);
        });

        item.appendChild(attendeesWrap);
        list.appendChild(item);
      });
  } catch (error) {
    console.error('❌ Failed to load call attendance:', error);
    list.innerHTML = '<div class="admin-item">Failed to load call attendance.</div>';
  }
}

function buildShopItemModal({ title, item, paymentItems = [], confirmMessage, requireDoubleConfirm, onSubmit }) {
  const existing = document.getElementById('adminEditModal');
  if (existing) existing.remove();

  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';
  modalOverlay.id = 'adminEditModal';

  const modalBox = document.createElement('div');
  modalBox.className = 'modal-box';
  modalBox.innerHTML = `<h2>${title}</h2>`;

  const fields = [
    { key: 'name', label: 'Name', value: item?.name || '' },
    { key: 'description', label: 'Description', value: item?.description || '' },
    { key: 'price', label: 'Price amount', value: item?.price ?? '' },
    { key: 'priceItemName', label: 'Payment item (leave blank for Volts)', value: item?.price_item_name ?? '', type: 'paymentItem' },
    { key: 'quantity', label: 'Quantity', value: item?.quantity ?? 1 },
  ];

  fields.forEach((field) => {
    const label = document.createElement('label');
    label.textContent = field.label;
    label.style.display = 'block';
    label.style.marginTop = '8px';
    modalBox.appendChild(label);

    const input = document.createElement('input');
    input.type = field.key === 'price' || field.key === 'quantity' ? 'number' : 'text';
    input.value = field.value;
    input.placeholder = field.label;
    input.dataset.key = field.key;
    input.style.margin = '6px 0';
    input.style.width = '100%';
    input.style.padding = '6px';
    if (field.type === 'paymentItem') {
      const listId = `shopPaymentItems-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      input.setAttribute('list', listId);
      const datalist = document.createElement('datalist');
      datalist.id = listId;
      paymentItems.filter((name) => name !== item?.name).forEach((name) => {
        const option = document.createElement('option');
        option.value = name;
        datalist.appendChild(option);
      });
      modalBox.appendChild(input);
      modalBox.appendChild(datalist);
      return;
    }
    modalBox.appendChild(input);
  });

  const visibilityRow = document.createElement('div');
  visibilityRow.style.display = 'flex';
  visibilityRow.style.gap = '16px';
  visibilityRow.style.alignItems = 'center';
  visibilityRow.style.marginTop = '10px';

  const visibilityLabel = document.createElement('div');
  visibilityLabel.textContent = 'Visibility';
  visibilityLabel.style.fontWeight = 'bold';
  visibilityRow.appendChild(visibilityLabel);

  const availableLabel = document.createElement('label');
  availableLabel.style.display = 'flex';
  availableLabel.style.gap = '8px';
  availableLabel.style.alignItems = 'center';
  const availableInput = document.createElement('input');
  availableInput.type = 'radio';
  availableInput.name = 'shopVisibility';
  availableInput.value = 'available';
  availableInput.checked = !item?.isHidden;
  availableLabel.appendChild(availableInput);
  availableLabel.appendChild(document.createTextNode('Available'));
  visibilityRow.appendChild(availableLabel);

  const hiddenLabel = document.createElement('label');
  hiddenLabel.style.display = 'flex';
  hiddenLabel.style.gap = '8px';
  hiddenLabel.style.alignItems = 'center';
  const hiddenInput = document.createElement('input');
  hiddenInput.type = 'radio';
  hiddenInput.name = 'shopVisibility';
  hiddenInput.value = 'hidden';
  hiddenInput.checked = !!item?.isHidden;
  hiddenLabel.appendChild(hiddenInput);
  hiddenLabel.appendChild(document.createTextNode('Hidden'));
  visibilityRow.appendChild(hiddenLabel);

  modalBox.appendChild(visibilityRow);

  const redeemableRow = document.createElement('div');
  redeemableRow.style.display = 'flex';
  redeemableRow.style.gap = '8px';
  redeemableRow.style.alignItems = 'center';
  redeemableRow.style.marginTop = '10px';

  const redeemableInput = document.createElement('input');
  redeemableInput.type = 'checkbox';
  redeemableInput.dataset.key = 'isRedeemable';
  redeemableInput.checked = item?.isRedeemable !== 0;
  redeemableRow.appendChild(redeemableInput);
  redeemableRow.appendChild(document.createTextNode('Redeemable'));
  modalBox.appendChild(redeemableRow);

  const buttons = document.createElement('div');
  buttons.className = 'modal-buttons';
  buttons.innerHTML = `
    <button class="confirm-button" id="adminEditConfirm">Confirm</button>
    <button class="cancel-button" id="adminEditCancel">Cancel</button>
  `;
  modalBox.appendChild(buttons);
  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  document.getElementById('adminEditCancel').addEventListener('click', () => modalOverlay.remove());
  document.getElementById('adminEditConfirm').addEventListener('click', () => {
    const data = {};
    modalBox.querySelectorAll('input').forEach((input) => {
      if (input.type === 'radio') return;
      if (input.type === 'checkbox') {
        data[input.dataset.key] = input.checked;
      } else {
        data[input.dataset.key] = input.value;
      }
    });

    const visibility = modalBox.querySelector('input[name="shopVisibility"]:checked')?.value || 'available';
    const isHidden = visibility === 'hidden';

    const name = String(data.name || '').trim();
    const description = String(data.description || '').trim();
    const price = Number(data.price);
    const priceItemName = String(data.priceItemName || '').trim();
    const quantity = Number(data.quantity);
    if (!name || !description) {
      showConfirmationPopup('❌ Name and description are required.');
      return;
    }
    if (!Number.isSafeInteger(price) || price <= 0) {
      showConfirmationPopup('❌ Price must be a positive whole number.');
      return;
    }
    if (priceItemName && priceItemName.toLowerCase() === name.toLowerCase()) {
      showConfirmationPopup('❌ An item cannot be priced in itself.');
      return;
    }
    if (!Number.isSafeInteger(quantity) || quantity < 0) {
      showConfirmationPopup('❌ Quantity must be a whole number of 0 or more.');
      return;
    }

    const submitPayload = {
      name,
      description,
      price,
      priceItemName,
      quantity,
      isAvailable: !isHidden,
      isHidden,
      isRedeemable: !!data.isRedeemable,
    };

    const runSubmit = async () => {
      await onSubmit(submitPayload);
      modalOverlay.remove();
    };

    if (requireDoubleConfirm) {
      confirmTwice(confirmMessage || 'Are you sure you want to edit this item?', runSubmit);
    } else {
      customConfirm(confirmMessage || 'Create this item?', runSubmit);
    }
  });
}

async function loadAdminShopItems() {
  const token = localStorage.getItem('token');
  const list = document.getElementById('adminShopItemsList');
  if (!token || !list) return;
  list.innerHTML = '';

  const createRow = document.createElement('div');
  createRow.className = 'admin-actions';
  const createBtn = document.createElement('button');
  createBtn.className = 'btn';
  createBtn.textContent = 'Create Item';
  createRow.appendChild(createBtn);
  list.appendChild(createRow);

  createBtn.addEventListener('click', async () => {
    const paymentItems = await getAdminShopItems(token);
    buildShopItemModal({
      title: 'Create Shop Item',
      item: { name: '', description: '', price: '', quantity: 1, isAvailable: 1, isHidden: 0, isRedeemable: 1 },
      paymentItems,
      confirmMessage: 'Create this shop item?',
      requireDoubleConfirm: false,
      onSubmit: async (data) => {
        const result = await adminActionRequest('/api/admin/shop-items/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(data),
        });
        if (result.ok) {
          adminShopItemsCache = null;
          loadAdminShopItems();
        }
      },
    });
  });

  try {
    const res = await fetch('/api/admin/shop-items', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('Failed to load shop items.');
    const items = await res.json();
    if (!Array.isArray(items) || items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'admin-item';
      empty.textContent = 'No shop items found.';
      list.appendChild(empty);
      return;
    }

    items.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'admin-item';

      const title = document.createElement('div');
      const statusFlags = [];
      if (item.isHidden) {
        statusFlags.push('Hidden');
      } else if (!item.isAvailable) {
        statusFlags.push('Unavailable');
      }
      const statusText = statusFlags.length ? ` (${statusFlags.join(', ')})` : '';
      title.innerHTML = `<strong>${item.name}</strong> — ${formatShopPrice(item)} | Qty: ${item.quantity}${statusText}`;
      row.appendChild(title);

      const desc = document.createElement('p');
      desc.textContent = item.description || '';
      row.appendChild(desc);

      const meta = document.createElement('div');
      meta.textContent = `Hidden: ${item.isHidden ? 'Yes' : 'No'} | Redeemable: ${item.isRedeemable ? 'Yes' : 'No'}`;
      row.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'admin-actions';

      const editBtn = document.createElement('button');
      editBtn.className = 'btn';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => {
        buildShopItemModal({
          title: `Edit ${item.name}`,
          item,
          paymentItems: items.map((candidate) => candidate.name),
          confirmMessage: 'Are you sure you want to edit this item?',
          requireDoubleConfirm: true,
          onSubmit: async (data) => {
            const result = await adminActionRequest(`/api/admin/shop-items/${item.itemID}/update`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify(data),
            });
            if (result.ok) {
              adminShopItemsCache = null;
              loadAdminShopItems();
            }
          },
        });
      });
      actions.appendChild(editBtn);

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'btn';
      deleteBtn.textContent = 'Delete';
      deleteBtn.addEventListener('click', () => {
        confirmTwice(`Delete "${item.name}"?`, async () => {
          const result = await adminActionRequest(`/api/admin/shop-items/${item.itemID}/delete`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          });
          if (result.ok) {
            adminShopItemsCache = null;
            loadAdminShopItems();
          }
        });
      });
      actions.appendChild(deleteBtn);

      row.appendChild(actions);
      list.appendChild(row);
    });
  } catch (error) {
    console.error('❌ Failed to load shop items:', error);
    const empty = document.createElement('div');
    empty.className = 'admin-item';
    empty.textContent = 'Failed to load shop items.';
    list.appendChild(empty);
  }
}

let adminPollingIntervalId = null;
function startAdminPolling() {
  if (adminPollingIntervalId) return;
  adminPollingIntervalId = setInterval(() => {
    const adminPage = document.getElementById('adminPage');
    if (!adminPage || adminPage.style.display !== 'block') return;
    if (document.getElementById('adminSubmissionsPanel')?.style.display === 'block') loadAdminPage();
    if (document.getElementById('adminXSubmissionsPanel')?.style.display === 'block') loadAdminXSubmissions();
    if (document.getElementById('adminUserPanel')?.style.display === 'block') loadAdminUsers();
    if (document.getElementById('adminTitleGiveawaysPanel')?.style.display === 'block') loadAdminTitleGiveaways();
    if (document.getElementById('adminGiveawaysPanel')?.style.display === 'block') loadAdminGiveaways();
    if (document.getElementById('adminRafflesPanel')?.style.display === 'block') loadAdminRaffles();
    if (document.getElementById('adminJoblistPanel')?.style.display === 'block') loadAdminJoblist();
    if (document.getElementById('adminRedemptionsPanel')?.style.display === 'block') loadAdminRedemptions();
    if (document.getElementById('adminShopItemsPanel')?.style.display === 'block') loadAdminShopItems();
    if (document.getElementById('adminUnclaimedItemsPanel')?.style.display === 'block') loadAdminUnclaimedItems();
    if (document.getElementById('adminCallAttendancePanel')?.style.display === 'block') loadAdminCallAttendance();
  }, 15000);
}

let chatPollingIntervalId = null;
let chatPresenceIntervalId = null;
let chatView = { recipientId: null };
const chatDrafts = new Map();
const chatSending = new Set();
let inboxLoading = false;
let inboxRenderKey = null;
const chatMessages = document.getElementById('chatMessages');
const chatRows = document.getElementById('chatRows');
const chatEmptyState = document.getElementById('chatEmptyState');
const chatLoadEarlier = document.getElementById('chatLoadEarlier');
const chatHistoryStatus = document.getElementById('chatHistoryStatus');
const chatSearch = document.getElementById('chatSearch');
const chatSearchForm = document.getElementById('chatSearchForm');
const chatSearchInput = document.getElementById('chatSearchInput');
const chatSearchStatus = document.getElementById('chatSearchStatus');
const chatSearchResults = document.getElementById('chatSearchResults');
const chatSearchMore = document.getElementById('chatSearchMore');
const chatRoomList = document.getElementById('chatRoomList');
const chatRoomForm = document.getElementById('chatRoomForm');
const chatRoomName = document.getElementById('chatRoomName');
const chatRoomStatus = document.getElementById('chatRoomStatus');
const chatReplyDraft = document.getElementById('chatReplyDraft');
const chatReplyDraftText = document.getElementById('chatReplyDraftText');
let chatRooms = [];
let chatRoomsLoading = false;
let chatRoomsRevision = 0;
let canManageChatRooms = false;
let chatRoomRenderKey = null;
const chatConversationList = document.getElementById('chatConversationList');
const chatNewDmForm = document.getElementById('chatNewDmForm');
const chatNewDmInput = document.getElementById('chatNewDmInput');
const chatNewDmResults = document.getElementById('chatNewDmResults');
const chatNewDmStatus = document.getElementById('chatNewDmStatus');
const chatCloseDmButton = document.getElementById('chatCloseDmButton');
const chatActionStatus = document.getElementById('chatActionStatus');
const chatReportDialog = document.getElementById('chatReportDialog');
const chatReportForm = document.getElementById('chatReportForm');
const chatReportReason = document.getElementById('chatReportReason');
const chatReportStatus = document.getElementById('chatReportStatus');
const chatReportSubmit = document.getElementById('submitChatReport');
const chatRpsChallengeButton = document.getElementById('chatRpsChallengeButton');
const rpsInbox = document.getElementById('rpsChallengeInbox');
const rpsInboxCount = document.getElementById('rpsInboxCount');
const rpsChallengeList = document.getElementById('rpsChallengeList');
const rpsInboxStatus = document.getElementById('rpsInboxStatus');
const rpsArena = document.getElementById('chatRpsArena');
const rpsArenaCount = document.getElementById('rpsArenaCount');
const rpsArenaMatches = document.getElementById('rpsArenaMatches');
const rpsArenaStatus = document.getElementById('rpsArenaStatus');
const rpsArenaReveal = document.getElementById('rpsArenaReveal');
const rpsArenaHistory = document.getElementById('rpsArenaHistory');
const rpsChallengeDialog = document.getElementById('rpsChallengeDialog');
const rpsChallengeForm = document.getElementById('rpsChallengeForm');
const rpsOpponentId = document.getElementById('rpsOpponentId');
const rpsWager = document.getElementById('rpsWager');
const rpsChallengeRecipient = document.getElementById('rpsChallengeRecipient');
const rpsChallengeStatus = document.getElementById('rpsChallengeStatus');
const sendRpsChallengeButton = document.getElementById('sendRpsChallenge');
let activeChatReport = null;
let adminReportLoadVersion = 0;
let rpsChallengeLoading = null;
let rpsActionPending = false;
let dismissedRpsInboxKey = '';
let latestRpsInboxKey = null;
let latestRpsHistoryRoundId = null;
let rpsLiveQueue = [];
let rpsLiveServerOffset = 0;
let rpsLiveTimer = null;
let dmMemberSearchVersion = 0;
let dmMemberSearchTimer = null;
const CHAT_AUTO_SCROLL_THRESHOLD = 48;
const RPS_MOVES = [
  ['rock', '🪨', 'Rock'],
  ['paper', '📄', 'Paper'],
  ['scissors', '✂️', 'Scissors'],
];

function openRpsChallengeDialog(member) {
  const opponentId = String(member?.userID || '');
  if (!canMessageMember(opponentId) || !rpsChallengeDialog) return;
  const opponentName = member?.username || opponentId;
  rpsChallengeForm.reset();
  rpsOpponentId.value = opponentId;
  rpsChallengeRecipient.textContent = `Challenge ${opponentName} and privately lock in your first move.`;
  rpsChallengeStatus.textContent = '';
  rpsChallengeDialog.showModal();
  rpsWager.focus();
}

function formatRpsExpiry(expiresAt) {
  const remainingMinutes = Math.max(1, Math.ceil((Number(expiresAt) - Date.now()) / 60000));
  if (remainingMinutes < 60) return `${remainingMinutes}m left`;
  const hours = Math.floor(remainingMinutes / 60);
  const minutes = remainingMinutes % 60;
  return `${hours}h${minutes ? ` ${minutes}m` : ''} left`;
}

function showRpsResult(message) {
  showConfirmationPopup(escapeHtml(message));
}

function playRpsResultEffect(stage, outcome, bonusAwarded = false) {
  if (!stage || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  stage.classList.add(`is-${outcome}`);
  if (bonusAwarded) stage.classList.add('is-bonus');

  const effect = document.createElement('div');
  effect.className = `rps-result-effect rps-result-effect-${outcome}`;
  effect.setAttribute('aria-hidden', 'true');

  const particleCount = outcome === 'win' ? (bonusAwarded ? 42 : 30) : outcome === 'draw' ? 12 : 0;
  const colors = ['#ffbd78', '#72dba5', '#79b8ff', '#f08b93', '#f7e38d', '#c59cff'];
  for (let index = 0; index < particleCount; index += 1) {
    const particle = document.createElement('i');
    particle.className = outcome === 'draw' ? 'rps-spark' : 'rps-confetti';
    particle.style.setProperty('--rps-particle-angle', `${(360 / particleCount) * index}deg`);
    particle.style.setProperty('--rps-particle-color', colors[index % colors.length]);
    particle.style.setProperty('--rps-particle-left', `${8 + ((index * 37) % 84)}%`);
    particle.style.setProperty('--rps-particle-delay', `${(index % 8) * 34}ms`);
    particle.style.setProperty('--rps-particle-drift', `${((index * 29) % 120) - 60}px`);
    effect.append(particle);
  }

  if (particleCount) stage.append(effect);
  window.setTimeout(() => effect.remove(), bonusAwarded ? 2800 : 2300);
}

function rpsMoveLabel(move) {
  const [, icon, label] = RPS_MOVES.find(([value]) => value === move) || ['', '❔', 'Unknown'];
  return `${icon} ${label}`;
}

function formatRpsResultTime(completedAt) {
  const date = new Date(Number(completedAt));
  return Number.isNaN(date.getTime()) ? 'Unknown time' : date.toLocaleString();
}

function makeRpsHistoryRow(match, perspectiveUserId = null) {
  const row = document.createElement('article');
  row.className = 'rps-history-row';
  const summary = document.createElement('div');
  summary.className = 'rps-history-match';
  const meta = document.createElement('div');
  meta.className = 'rps-history-meta';
  const time = document.createElement('time');
  time.className = 'rps-history-time';
  const completedDate = new Date(Number(match.completedAt));
  if (!Number.isNaN(completedDate.getTime())) time.dateTime = completedDate.toISOString();
  time.textContent = formatRpsResultTime(match.completedAt);

  if (perspectiveUserId) {
    const outcome = match.outcome === 'win' ? 'Win' : match.outcome === 'loss' ? 'Loss' : 'Draw';
    row.classList.add(`is-${match.outcome}`);
    const label = document.createElement('span');
    label.className = 'rps-history-outcome';
    label.textContent = outcome;
    summary.append(label, ` vs ${match.opponentName || match.opponentId}`);
    meta.textContent = `${rpsMoveLabel(match.yourMove)} vs ${rpsMoveLabel(match.theirMove)} · ${match.wager} Volt${match.wager === 1 ? '' : 's'}`;
  } else {
    const draw = !match.winnerId;
    const winnerName = match.winnerId === match.challengerId ? match.challengerName : match.opponentName;
    row.classList.add(draw ? 'is-draw' : 'is-win');
    summary.textContent = draw
      ? `${match.challengerName} drew with ${match.opponentName}`
      : `${winnerName} defeated ${match.winnerId === match.challengerId ? match.opponentName : match.challengerName}`;
    meta.textContent = `${rpsMoveLabel(match.challengerMove)} vs ${rpsMoveLabel(match.opponentMove)} · ${match.wager} Volt${match.wager === 1 ? '' : 's'}`;
  }
  row.append(summary, time, meta);
  return row;
}

async function loadCommunityRpsHistory() {
  if (!rpsArenaHistory || !isLoggedIn()) return;
  try {
    const response = await fetch('/api/rps/challenges/history', { headers: getAuthHeaders(), cache: 'no-store' });
    const result = await parseResponsePayload(response);
    if (!response.ok) throw new Error(result.message || 'Could not load match history.');
    const matches = Array.isArray(result.matches) ? result.matches : [];
    rpsArenaHistory.replaceChildren(...(matches.length
      ? matches.map((match) => makeRpsHistoryRow(match))
      : [Object.assign(document.createElement('p'), { className: 'rps-history-empty', textContent: 'No completed RPS matches yet.' })]));
  } catch (error) {
    rpsArenaHistory.replaceChildren(Object.assign(document.createElement('p'), {
      className: 'rps-history-empty',
      textContent: error.message || 'Could not load match history.',
    }));
  }
}

function resetUserProfileRps() {
  const section = document.getElementById('userProfileRps');
  if (section) section.hidden = true;
}

async function loadUserProfileRps(userId, expectedVersion) {
  const section = document.getElementById('userProfileRps');
  const history = document.getElementById('userProfileRpsHistory');
  if (!section || !history || !userId) return;
  section.hidden = false;
  history.replaceChildren(Object.assign(document.createElement('p'), {
    className: 'rps-history-empty', textContent: 'Loading RPS record…',
  }));
  try {
    const response = await fetch(`/api/rps/challenges/history?${new URLSearchParams({ userId })}`, {
      headers: getAuthHeaders(), cache: 'no-store',
    });
    const result = await parseResponsePayload(response);
    if (!response.ok) throw new Error(result.message || 'Could not load RPS record.');
    if (expectedVersion !== profileLoadVersion || String(userId) !== String(currentProfileUserId)) return;
    const stats = result.stats || {};
    document.getElementById('userProfileRpsWins').textContent = String(stats.wins || 0);
    document.getElementById('userProfileRpsLosses').textContent = String(stats.losses || 0);
    document.getElementById('userProfileRpsDraws').textContent = String(stats.draws || 0);
    document.getElementById('userProfileRpsPlayed').textContent = `${stats.played || 0} match${stats.played === 1 ? '' : 'es'} played`;
    const matches = Array.isArray(result.matches) ? result.matches : [];
    history.replaceChildren(...(matches.length
      ? matches.map((match) => makeRpsHistoryRow(match, userId))
      : [Object.assign(document.createElement('p'), { className: 'rps-history-empty', textContent: 'No completed RPS matches yet.' })]));
  } catch (error) {
    if (expectedVersion !== profileLoadVersion) return;
    history.replaceChildren(Object.assign(document.createElement('p'), {
      className: 'rps-history-empty', textContent: error.message || 'Could not load RPS record.',
    }));
  }
}

function renderCommunityRpsReveal(container, round, serverTime) {
  if (container.firstElementChild && container.dataset.roundId === (round?.id || '')) return;
  container.dataset.roundId = round?.id || '';
  const stage = document.createElement('div');
  stage.className = 'rps-stage';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  if (!round) {
    status.textContent = 'No live matches are queued.';
    stage.append(status);
    container.replaceChildren(stage);
    return;
  }

  const players = document.createElement('div');
  players.className = 'rps-stage-players';
  function makeMove(name) {
    const card = document.createElement('div');
    card.className = 'rps-move';
    const player = document.createElement('strong');
    player.textContent = name;
    const icon = document.createElement('span');
    icon.className = 'rps-move-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '🔒';
    const label = document.createElement('span');
    label.textContent = 'Locked in';
    card.append(player, icon, label);
    return { card, icon, label };
  }
  const challenger = makeMove(round.challengerName || round.challengerId);
  const opponent = makeMove(round.opponentName || round.opponentId);
  const countdown = document.createElement('span');
  countdown.className = 'rps-countdown';
  countdown.setAttribute('aria-hidden', 'true');
  players.append(challenger.card, countdown, opponent.card);
  stage.append(players, status);
  container.replaceChildren(stage);

  const revealAt = performance.now() + (Number(round.revealAt) - Number(serverTime));
  const animate = revealAt > performance.now() && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function tick() {
    if (!stage.isConnected) return;
    const remaining = revealAt - performance.now();
    if (remaining > 0) {
      countdown.textContent = String(Math.ceil(remaining / 1000));
      setTimeout(tick, (remaining % 1000 || 1000) + 12);
      return;
    }
    for (const [player, move] of [
      [challenger, round.challengerMove],
      [opponent, round.opponentMove],
    ]) {
      const [, icon, label] = RPS_MOVES.find(([value]) => value === move) || ['', '❔', 'Unknown'];
      player.icon.textContent = icon;
      player.label.textContent = label;
    }
    const winner = round.winnerId === round.challengerId
      ? challenger
      : round.winnerId === round.opponentId ? opponent : null;
    winner?.card.classList.add('is-winner');
    countdown.textContent = 'VS';
    const wager = `${round.wager} Volt${round.wager === 1 ? '' : 's'}`;
    status.textContent = winner
      ? `${winner === challenger ? round.challengerName : round.opponentName} wins ${wager}!`
      : 'Draw. No Volts exchanged.';
    if (animate) {
      const outcome = winner ? 'win' : 'draw';
      stage.classList.add('is-revealed');
      playRpsResultEffect(stage, outcome);
    }
  }
  status.textContent = 'Both moves are locked in. Revealing…';
  tick();
}

function isRoboLoungeView() {
  return chatIsVisible() && !chatView?.recipientId && Number(chatView?.room?.id) === 0;
}

function syncRpsArenaVisibility() {
  if (!rpsArena) return;
  const visible = isRoboLoungeView();
  rpsArena.hidden = !visible;
  if (!visible) rpsArena.open = false;
}

function renderRpsLiveQueue(live, serverTime) {
  rpsLiveQueue = Array.isArray(live) ? live : [];
  rpsLiveServerOffset = Date.now() - Number(serverTime || Date.now());
  clearTimeout(rpsLiveTimer);
  rpsLiveTimer = null;
  if (!isRoboLoungeView()) return;

  const now = Date.now() - rpsLiveServerOffset;
  let index = -1;
  for (let candidate = 0; candidate < rpsLiveQueue.length; candidate += 1) {
    if (Number(rpsLiveQueue[candidate].showAt) <= now) index = candidate;
  }
  const round = index >= 0 ? rpsLiveQueue[index] : null;
  renderCommunityRpsReveal(rpsArenaReveal, round, now);

  const next = rpsLiveQueue[index + 1];
  if (next) {
    const delay = Math.max(20, Number(next.showAt) - now + 20);
    rpsLiveTimer = setTimeout(() => renderRpsLiveQueue(rpsLiveQueue, Date.now() - rpsLiveServerOffset), delay);
  }
}

function setRpsActionsDisabled(disabled) {
  for (const list of [rpsChallengeList, rpsArenaMatches]) {
    list.querySelectorAll('button').forEach((button) => { button.disabled = disabled; });
  }
}

async function changeRpsChallenge(challenge, action, choice = null) {
  if (rpsActionPending) return;
  rpsActionPending = true;
  setRpsActionsDisabled(true);
  if (isRoboLoungeView()) rpsArena.open = true;
  const status = rpsArenaIsVisible() ? rpsArenaStatus : rpsInboxStatus;
  status.textContent = action === 'respond'
    ? 'Revealing moves…'
    : action === 'cancel' ? 'Cancelling challenge…' : 'Declining challenge…';
  try {
    const path = `/api/rps/challenges/${encodeURIComponent(challenge.opponentId)}`;
    const url = action === 'respond' ? `${path}/respond` : `${path}?${new URLSearchParams({ roundId: challenge.id })}`;
    const response = await fetch(url, {
      method: action === 'respond' ? 'POST' : 'DELETE',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      ...(action === 'respond' && { body: JSON.stringify({ choice, roundId: challenge.id }) }),
    });
    const result = await parseResponsePayload(response);
    if (!response.ok) throw new Error(result.message || 'Could not update the RPS challenge.');
    status.textContent = '';
    if (result.round && isRoboLoungeView()) {
      rpsArena.open = true;
      await loadRpsChallenges(true);
    } else if (result.round) {
      status.textContent = `${result.message} The live reveal is queued in the Robo Lounge.`;
    } else {
      status.textContent = result.message;
    }
    if (!result.round || !isRoboLoungeView()) await loadRpsChallenges(true);
    if (action === 'respond') fetchVoltBalance();
  } catch (error) {
    status.textContent = error.message || 'Could not update the RPS challenge.';
    await loadRpsChallenges(true);
  } finally {
    rpsActionPending = false;
    setRpsActionsDisabled(false);
  }
}

function renderRpsChallenges(challenges) {
  const incoming = Array.isArray(challenges?.incoming) ? challenges.incoming : [];
  const outgoing = Array.isArray(challenges?.outgoing) ? challenges.outgoing : [];
  const active = [...incoming, ...outgoing];
  const recent = challenges.recent?.[0];
  const live = Array.isArray(challenges?.live) ? challenges.live : [];
  if (recent?.id && latestRpsHistoryRoundId !== recent.id) {
    latestRpsHistoryRoundId = recent.id;
    if (rpsArenaIsVisible()) void loadCommunityRpsHistory();
  }
  renderRpsLiveQueue(live, challenges.serverTime);
  const queued = live.filter((round) => Number(round.showAt) > Number(challenges.serverTime)).length;
  rpsArenaCount.textContent = incoming.length
    ? `${incoming.length} incoming`
    : outgoing.length ? `${outgoing.length} waiting` : queued ? `${queued} queued` : live.length ? 'Live' : '';
  rpsInboxCount.textContent = String(incoming.length);
  const key = JSON.stringify(active.map(({ id, opponentName, wager }) => [id, opponentName, wager]));
  if (latestRpsInboxKey !== key) {
    latestRpsInboxKey = key;
    rpsChallengeList.replaceChildren(...active.map(makeRpsChallengeCard));
    rpsArenaMatches.replaceChildren(...active.map(makeRpsChallengeCard));
    setRpsActionsDisabled(rpsActionPending);
  }
  rpsInbox.hidden = rpsArenaIsVisible() || !active.length || dismissedRpsInboxKey === key;
  if (recent && challenges.serverTime - recent.completedAt < 11000 && !rpsActionPending) {
    // A round can finish on the other player's browser or in Discord.
    if (rpsArenaReveal.dataset.balanceRound !== recent.id) {
      rpsArenaReveal.dataset.balanceRound = recent.id;
      void fetchVoltBalance();
    }
  }
}

function rpsArenaIsVisible() {
  return isRoboLoungeView() && rpsArena.open;
}

function makeRpsChallengeCard(challenge) {
  const incoming = challenge.direction === 'incoming';
  const card = document.createElement('article');
  card.className = incoming ? 'rps-challenge-card' : 'rps-challenge-card rps-challenge-outgoing';
  const opponent = document.createElement('strong');
  const name = challenge.opponentName || challenge.opponentId;
  opponent.textContent = incoming ? name : `Waiting for ${name}`;
  const meta = document.createElement('div');
  meta.className = 'rps-challenge-meta';
  const wager = document.createElement('span');
  wager.textContent = `${challenge.wager} Volt${challenge.wager === 1 ? '' : 's'} wagered`;
  const expiry = document.createElement('span');
  expiry.textContent = formatRpsExpiry(challenge.expiresAt);
  meta.append(wager, expiry);
  card.append(opponent, meta);
  const actions = document.createElement('div');
  actions.className = 'rps-challenge-actions';

  if (incoming) {
    const choice = document.createElement('select');
    choice.className = 'rps-response-choice';
    choice.setAttribute('aria-label', `Your move against ${name}`);
    choice.required = true;
    choice.add(new Option('Choose your move', ''));
    for (const [value, icon, label] of RPS_MOVES) choice.add(new Option(`${icon} ${label}`, value));
    const decline = makeChatAction('Decline', () => changeRpsChallenge(challenge, 'decline'));
    const play = makeChatAction('Play', () => {
      if (choice.reportValidity()) void changeRpsChallenge(challenge, 'respond', choice.value);
    });
    play.classList.add('confirm-button');
    actions.append(decline, play);
    card.append(choice);
  } else {
    actions.append(makeChatAction('Cancel challenge', () => changeRpsChallenge(challenge, 'cancel')));
  }
  card.append(actions);
  return card;
}

async function loadRpsChallenges(force = false) {
  if (!isLoggedIn()) return;
  if (rpsChallengeLoading) {
    if (!force) return rpsChallengeLoading;
    await rpsChallengeLoading;
  }
  const token = getAuthToken();
  const request = refreshRpsChallenges(force, token);
  rpsChallengeLoading = request;
  try {
    await request;
  } finally {
    if (rpsChallengeLoading === request) rpsChallengeLoading = null;
  }
}

async function refreshRpsChallenges(force, token) {
  try {
    const response = await fetch('/api/rps/challenges', { headers: getAuthHeaders(), cache: 'no-store' });
    const challenges = await parseResponsePayload(response);
    if (token !== getAuthToken()) return;
    if (!response.ok) throw new Error(challenges.message || 'Could not load RPS challenges.');
    if (force) dismissedRpsInboxKey = '';
    renderRpsChallenges(challenges);
  } catch (error) {
    console.error('Failed to load RPS challenges:', error);
    if (rpsArenaIsVisible() && latestRpsInboxKey === null) {
      rpsArenaStatus.textContent = 'Could not load RPS challenges. Retrying…';
    }
  }
}

rpsChallengeForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (sendRpsChallengeButton.disabled) return;
  const choice = new FormData(rpsChallengeForm).get('rpsChoice');
  sendRpsChallengeButton.disabled = true;
  rpsChallengeStatus.textContent = 'Sending challenge…';
  try {
    const response = await fetch('/api/rps/challenges', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        opponentId: rpsOpponentId.value,
        wager: Number(rpsWager.value),
        choice,
      }),
    });
    const result = await parseResponsePayload(response);
    if (!response.ok) throw new Error(result.message || 'Could not send the RPS challenge.');
    rpsChallengeDialog.close();
    if (isRoboLoungeView()) {
      rpsArena.open = true;
      rpsArenaStatus.textContent = result.message;
    } else {
      showRpsResult(result.message);
    }
    await loadRpsChallenges(true);
  } catch (error) {
    rpsChallengeStatus.textContent = error.message || 'Could not send the RPS challenge.';
  } finally {
    sendRpsChallengeButton.disabled = false;
  }
});
document.getElementById('cancelRpsChallenge')?.addEventListener('click', () => rpsChallengeDialog?.close());
document.getElementById('dismissRpsInbox')?.addEventListener('click', () => {
  dismissedRpsInboxKey = latestRpsInboxKey;
  rpsInbox.hidden = true;
});
chatRpsChallengeButton?.addEventListener('click', () => {
  openRpsChallengeDialog({ userID: chatView.recipientId, username: document.getElementById('chatTitle')?.textContent });
});
rpsArena.addEventListener('toggle', () => {
  if (!isRoboLoungeView()) return;
  void loadRpsChallenges();
  if (rpsArena.open) void loadCommunityRpsHistory();
});
setInterval(() => {
  if (document.visibilityState === 'visible' && chatIsVisible()) void loadRpsChallenges();
}, 1000);
setInterval(() => {
  if (document.visibilityState === 'visible' && !chatIsVisible()) void loadRpsChallenges();
}, 10000);
window.addEventListener('focus', () => void loadRpsChallenges());
loadRpsChallenges();

function syncChatComposer() {
  if (!chatInput) return;
  if (chatCharacterCount) chatCharacterCount.textContent = `${chatInput.value.length} / 500`;
  if (sendChatButton) {
    sendChatButton.disabled = !chatInput.value.trim() || chatSending.has(chatView.key);
  }
  chatInput.style.height = 'auto';
  chatInput.style.height = `${Math.min(chatInput.scrollHeight + 2, 120)}px`;
}

chatForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  sendChatMessage();
});
chatInput?.addEventListener('input', () => {
  chatDrafts.set(chatView.key, chatInput.value);
  syncChatComposer();
});
chatInput?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    chatForm?.requestSubmit();
  }
});
chatNewMessagesButton?.addEventListener('click', () => {
  scrollChatToLatest(chatView);
  chatMessages.focus({ preventScroll: true });
});
chatLoadEarlier?.addEventListener('click', () => loadEarlierChatMessages(chatView));
chatSearchForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  const query = chatSearchInput.value.trim();
  if (!query) return;
  chatView.search = { query, before: null };
  chatSearchResults.replaceChildren();
  loadChatSearch(chatView);
});
chatSearchMore?.addEventListener('click', () => loadChatSearch(chatView));
chatRoomForm?.addEventListener('submit', createChatRoom);
document.getElementById('chatCancelReply')?.addEventListener('click', () => setChatReply(chatView, null));
window.addEventListener('focus', () => markCurrentDmRead(chatView));
document.addEventListener('visibilitychange', () => markCurrentDmRead(chatView));
chatSearch?.addEventListener('toggle', () => markCurrentDmRead(chatView));
chatMessages?.addEventListener('scroll', () => {
  if (!chatView.rows || !chatIsVisible()) return;
  if (chatIsNearLatest()) {
    chatView.unseen.clear();
    updateChatNewMessages(chatView);
    markCurrentDmRead(chatView);
  }
  if (chatMessages.scrollTop <= CHAT_AUTO_SCROLL_THRESHOLD && !chatView.historyError) {
    loadEarlierChatMessages(chatView);
  }
}, { passive: true });
document.getElementById('chatLoungeButton')?.addEventListener('click', () => openChatView());
chatCloseDmButton?.addEventListener('click', () => {
  if (chatView.recipientId) closeDirectConversation({
    userID: chatView.recipientId,
    username: chatView.recipientName,
  }, chatCloseDmButton);
});
document.getElementById('cancelChatReport')?.addEventListener('click', () => chatReportDialog.close());
chatReportDialog?.addEventListener('cancel', (event) => {
  if (chatReportSubmit.disabled) event.preventDefault();
});
chatReportForm?.addEventListener('submit', submitChatReport);
document.getElementById('refreshChatReports')?.addEventListener('click', loadAdminChatReports);
syncChatComposer();

function canMessageMember(userId) {
  const currentUserId = localStorage.getItem('discordUserID');
  return isLoggedIn() && currentUserId && /^\d{15,25}$/.test(userId) && String(userId) !== currentUserId;
}

function openChatView(member = null, room = { id: 0, name: 'Robo Lounge' }) {
  if (!isLoggedIn() || (member && !canMessageMember(member.userID))) return;

  const recipientId = member ? String(member.userID) : null;
  const recipientName = member?.username || recipientId;
  const title = document.getElementById('chatTitle');
  const loungeButton = document.getElementById('chatLoungeButton');
  const view = {
    key: recipientId ? `dm:${recipientId}` : `room:${room.id}`,
    room,
    recipientId, recipientName, canRemove: false, rows: new Map(), unseen: new Set(),
    latestId: 0, before: null, changeCursor: null, loading: null,
    historyLoading: false, historyError: false,
    readThrough: 0, peerReadThrough: 0, pendingReceipts: new Map(),
    reply: null, search: null,
  };
  chatView = view;
  showSection('chatSection');
  syncRpsArenaVisibility();
  document.getElementById('chatChannelLabel').textContent = member ? 'Direct message' : 'Community channel';
  title.textContent = member ? recipientName : room.name;
  document.getElementById('chatSubtitle').textContent = member
    ? 'Private conversation. Reporting a message shares your saved conversation with Volt admins.'
    : 'Catch up with the crew and share what you are working on.';
  document.getElementById('chatPresencePanel').hidden = Boolean(member);
  if (chatRpsChallengeButton) chatRpsChallengeButton.hidden = !member;
  if (chatCloseDmButton) chatCloseDmButton.hidden = !member;
  loungeButton.hidden = !member && room.id === 0;
  chatMessages.setAttribute('aria-label', member ? `Messages with ${recipientName}` : 'Chat messages');
  chatRows.replaceChildren();
  chatSearch.open = false;
  chatSearchInput.value = '';
  chatSearchResults.replaceChildren();
  chatSearchStatus.textContent = '';
  chatSearchMore.hidden = true;
  setChatReply(view, null);
  chatEmptyState.textContent = 'Loading messages…';
  chatEmptyState.hidden = false;
  updateChatHistoryControls(view);
  chatActionStatus.textContent = '';
  chatNewMessagesButton.hidden = true;
  chatInput.value = chatDrafts.get(view.key) || '';
  syncChatComposer();
  setChatConnectionStatus('Connecting…');
  updateActiveConversation();
  renderChatRooms();
  loadChatMessages();
  refreshChatSidebar();
  startChatPolling();
  startChatPresencePolling();
  if (member || room.id) title.focus();
  checkCurrentUserIsAdmin().then((isAdmin) => {
    if (view !== chatView) return;
    canManageChatRooms = Boolean(isAdmin);
    renderChatRooms();
    if (!isAdmin || member) return;
    view.canRemove = true;
    for (const [id, row] of view.rows) {
      addChatDeleteButton(row.querySelector('.chat-message-header'), id, view);
    }
  });
}

function chatIsVisible() {
  return document.getElementById('chatSection')?.style.display === 'block';
}

function chatMessagesUrl(view, params = {}) {
  const base = view.recipientId ? `/api/chat/direct/${encodeURIComponent(view.recipientId)}` : '/api/chat/messages';
  const query = new URLSearchParams(params);
  if (!view.recipientId && view.room.id) query.set('room', view.room.id);
  return query.size ? `${base}?${query}` : base;
}

function setChatConnectionStatus(message, isError = false) {
  const status = document.querySelector('.chat-connection');
  const text = document.getElementById('chatConnectionText');
  if (text && text.textContent !== message) text.textContent = message;
  status?.classList.toggle('is-error', isError);
}

function formatChatTimestamp(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp)) return '';

  const date = new Date(timestamp * 1000);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return new Intl.DateTimeFormat(undefined, sameDay
    ? { hour: 'numeric', minute: '2-digit' }
    : { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
  ).format(date);
}

function openChatUserProfile(userId) {
  fetchUserHoldingsFor(userId);
  if (typeof showSection === 'function') {
    showSection('userProfileSection', { profileUserId: userId });
  }
}

function makeChatMessageRow(msg, view) {
  const currentUserId = localStorage.getItem('discordUserID');
  const row = document.createElement('article');
  const isSelf = String(msg.userID) === String(currentUserId);
  row.className = `chat-message ${msg.is_admin ? 'admin' : 'user'}${isSelf ? ' self' : ''}`;

  const displayName = msg.username || msg.userID || 'Unknown';
  const avatar = document.createElement('button');
  avatar.type = 'button';
  avatar.className = 'chat-avatar';
  avatar.setAttribute('aria-label', `View ${displayName}'s profile`);
  avatar.addEventListener('click', () => openChatUserProfile(msg.userID));

  const avatarFallback = document.createElement('span');
  avatarFallback.className = 'chat-avatar-fallback';
  avatarFallback.textContent = String(displayName).trim().charAt(0).toUpperCase() || '?';

  const avatarImage = document.createElement('img');
  avatarImage.className = 'chat-avatar-image';
  avatarImage.alt = '';
  avatar.append(avatarFallback, avatarImage);
  hydrateUserAvatar(msg.userID, avatarImage);

  const content = document.createElement('div');
  content.className = 'chat-message-content';

  const header = document.createElement('div');
  header.className = 'chat-message-header';

  const name = document.createElement('button');
  name.type = 'button';
  name.className = 'chat-author';
  name.textContent = isSelf ? `${displayName} (you)` : displayName;
  name.addEventListener('click', () => openChatUserProfile(msg.userID));
  header.appendChild(name);

  if (msg.is_admin) {
    const badge = document.createElement('span');
    badge.className = 'chat-admin-badge';
    badge.textContent = 'Admin';
    header.appendChild(badge);
  }

  const createdAt = Number(msg.created_at);
  if (Number.isFinite(createdAt)) {
    const timestamp = document.createElement('time');
    const createdDate = new Date(createdAt * 1000);
    timestamp.className = 'chat-timestamp';
    timestamp.dateTime = createdDate.toISOString();
    timestamp.textContent = formatChatTimestamp(createdAt);
    timestamp.title = createdDate.toLocaleString();
    header.appendChild(timestamp);
  }

  header.appendChild(makeChatAction('Reply', () => setChatReply(view, msg, true)));
  if (view.recipientId && isSelf) {
    const receipt = document.createElement('span');
    receipt.className = 'chat-read-state';
    receipt.textContent = msg.id <= view.peerReadThrough ? 'Read' : 'Sent';
    if (msg.id > view.peerReadThrough) view.pendingReceipts.set(msg.id, receipt);
    header.appendChild(receipt);
  }

  if (view.recipientId && !isSelf) {
    const report = makeChatAction(msg.reported ? 'Reported' : 'Report', () => {
      activeChatReport = { id: msg.id, view };
      chatReportForm.reset();
      chatReportStatus.textContent = '';
      chatReportDialog.showModal();
    });
    report.dataset.chatReport = '';
    report.disabled = Boolean(msg.reported);
    header.appendChild(report);
  } else if (view.canRemove) {
    addChatDeleteButton(header, msg.id, view);
  }

  const text = document.createElement('p');
  text.className = 'chat-message-text';
  text.textContent = msg.message;

  content.appendChild(header);
  if (msg.replyTo) {
    const quote = document.createElement('div');
    quote.className = 'chat-reply';
    quote.dataset.replyTo = msg.replyTo;
    quote.textContent = msg.replyMessage ? `${msg.replyAuthor || 'Member'}: ${msg.replyMessage}` : 'Original message unavailable';
    content.appendChild(quote);
  }
  content.appendChild(text);
  row.appendChild(avatar);
  row.appendChild(content);
  return row;
}

function makeChatAction(label, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'chat-message-action';
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

function addChatDeleteButton(header, id, view) {
  header.appendChild(makeChatAction('Delete', (event) => removePublicChatMessage(id, view, event.currentTarget)));
}

function setChatReply(view, message, focus = false) {
  if (view !== chatView) return;
  view.reply = message;
  chatReplyDraft.hidden = !message;
  chatReplyDraftText.textContent = message ? `Replying to ${message.username}: ${message.message.slice(0, 120)}` : '';
  if (focus) chatInput.focus({ preventScroll: true });
}

async function removePublicChatMessage(id, view, button) {
  if (!window.confirm(`Delete this message from ${view.room.name} for everyone?`)) return;
  button.disabled = true;
  try {
    const response = await fetch(`/api/chat/messages/${id}`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
    });
    if (!response.ok && response.status !== 404) {
      const payload = await parseResponsePayload(response);
      throw new Error(payload.message || 'Could not delete this message.');
    }
    if (view === chatView) chatActionStatus.textContent = 'Message removed.';
    await refreshChatAfterModeration(view);
  } catch (error) {
    if (view === chatView) chatActionStatus.textContent = error.message || 'Could not delete this message.';
  } finally {
    button.disabled = false;
  }
}

async function submitChatReport(event) {
  event.preventDefault();
  if (!activeChatReport || chatReportSubmit.disabled) return;
  const { id, view } = activeChatReport;
  const cancel = document.getElementById('cancelChatReport');
  chatReportSubmit.disabled = true;
  cancel.disabled = true;
  chatReportStatus.textContent = '';
  try {
    const response = await fetch(`/api/chat/direct/messages/${id}/report`, {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ reason: chatReportReason.value, shareConversation: true }),
    });
    if (!response.ok) {
      const payload = await parseResponsePayload(response);
      throw new Error(payload.message || 'Could not submit this report.');
    }
    chatReportDialog.close();
    if (view === chatView) chatActionStatus.textContent = 'Report sent to Volt admins.';
    await refreshChatAfterModeration(view);
  } catch (error) {
    chatReportStatus.textContent = error.message || 'Could not submit this report.';
  } finally {
    chatReportSubmit.disabled = false;
    cancel.disabled = false;
  }
}

async function refreshChatAfterModeration(view) {
  await view.loading;
  if (view === chatView && chatIsVisible()) await loadChatMessages();
}

async function loadAdminChatReports() {
  const list = document.getElementById('adminChatReportList');
  const status = document.getElementById('adminChatReportStatus');
  const refresh = document.getElementById('refreshChatReports');
  const version = ++adminReportLoadVersion;
  refresh.disabled = true;
  status.textContent = 'Loading reports…';
  list.replaceChildren();
  try {
    const response = await fetch('/api/chat/direct/reports', { headers: getAuthHeaders() });
    const reports = await parseResponsePayload(response);
    if (version !== adminReportLoadVersion) return;
    if (!response.ok) throw new Error(reports.message || 'Could not load reports.');
    reports.forEach((report) => {
      const card = document.createElement('article');
      card.className = 'chat-report-card';
      const title = document.createElement('h4');
      title.textContent = `${report.senderName} (${report.senderId})`;
      const meta = document.createElement('p');
      meta.textContent = `Reported by ${report.reporterName} (${report.reporterId}) · ${formatChatTimestamp(report.reportedAt)}`;
      const message = document.createElement('blockquote');
      message.textContent = report.message;
      const reason = document.createElement('p');
      reason.textContent = report.reason ? `Reason: ${report.reason}` : 'No reason provided.';
      const actions = document.createElement('div');
      actions.className = 'chat-report-actions';
      actions.append(
        makeChatAction('Dismiss report', () => resolveAdminChatReport(report.messageId, 'dismiss', actions)),
        makeChatAction('Remove message', () => resolveAdminChatReport(report.messageId, 'remove', actions)),
      );
      const conversation = report.conversationShared
        ? renderAdminReportConversation(report.messageId)
        : document.createElement('p');
      if (!report.conversationShared) conversation.textContent = 'Only the reported message was shared.';
      card.append(title, meta, message, reason, conversation, actions);
      list.appendChild(card);
    });
    status.textContent = reports.length ? '' : 'No pending reports.';
  } catch (error) {
    if (version === adminReportLoadVersion) status.textContent = error.message || 'Could not load reports.';
  } finally {
    if (version === adminReportLoadVersion) refresh.disabled = false;
  }
}

function renderAdminReportConversation(reportMessageId) {
  const details = document.createElement('details');
  details.className = 'chat-report-conversation';
  const summary = document.createElement('summary');
  summary.textContent = 'Full conversation at time of report';
  const list = document.createElement('ol');
  const status = document.createElement('p');
  status.className = 'chat-moderation-status';
  status.setAttribute('role', 'status');
  const more = makeChatAction('Load more messages', loadPage);
  more.hidden = true;
  details.append(summary, list, status, more);

  let cursor = 0;
  let loaded = false;
  details.addEventListener('toggle', () => {
    if (details.open && !loaded) loadPage();
  });

  async function loadPage() {
    if (more.disabled) return;
    more.disabled = true;
    status.textContent = 'Loading conversation…';
    try {
      const response = await fetch(`/api/chat/direct/reports/${reportMessageId}/conversation?after=${cursor}`, {
        headers: getAuthHeaders(),
      });
      const page = await parseResponsePayload(response);
      if (!response.ok) throw new Error(page.message || 'Could not load the conversation.');
      for (const message of page.messages) {
        const row = document.createElement('li');
        const meta = document.createElement('p');
        const date = new Date(message.sentAt * 1000).toLocaleString();
        meta.textContent = `${message.senderName} (${message.senderId}) · ${date}`;
        if (message.id === reportMessageId) {
          row.classList.add('is-reported');
          meta.textContent += ' · Reported message';
        }
        if (message.removed) meta.textContent += ' · Removed from chat';
        const body = document.createElement('p');
        body.className = 'chat-message-text';
        body.textContent = message.message;
        row.append(meta, body);
        list.appendChild(row);
      }
      loaded = true;
      cursor = page.nextCursor;
      more.textContent = 'Load more messages';
      more.hidden = cursor === null;
      status.textContent = list.childElementCount ? '' : 'No conversation messages are available.';
    } catch (error) {
      status.textContent = error.message || 'Could not load the conversation.';
      more.textContent = 'Retry loading messages';
      more.hidden = false;
    } finally {
      more.disabled = false;
    }
  }

  return details;
}

async function resolveAdminChatReport(id, action, actions) {
  if (action === 'remove' && !window.confirm('Remove this reported message from the conversation for both members?')) return;
  const buttons = actions.querySelectorAll('button');
  buttons.forEach((button) => { button.disabled = true; });
  const status = document.getElementById('adminChatReportStatus');
  try {
    const response = await fetch(`/api/chat/direct/reports/${id}`, {
      method: 'PATCH',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ action }),
    });
    if (!response.ok) {
      const payload = await parseResponsePayload(response);
      throw new Error(payload.message || 'Could not resolve this report.');
    }
    await loadAdminChatReports();
  } catch (error) {
    status.textContent = error.message || 'Could not resolve this report.';
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
}

function chatIsNearLatest() {
  return chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight <= CHAT_AUTO_SCROLL_THRESHOLD;
}

function updateChatNewMessages(view) {
  const count = view.unseen.size;
  chatNewMessagesButton.hidden = count === 0;
  chatNewMessagesButton.textContent = `↓ ${count} new ${count === 1 ? 'message' : 'messages'}`;
}

function scrollChatToLatest(view) {
  chatMessages.scrollTop = chatMessages.scrollHeight;
  view.unseen.clear();
  updateChatNewMessages(view);
}

function updateChatHistoryControls(view) {
  chatLoadEarlier.hidden = view.before === null;
  chatLoadEarlier.setAttribute('aria-disabled', String(view.historyLoading));
  chatLoadEarlier.textContent = view.historyLoading ? 'Loading earlier messages…'
    : view.historyError ? 'Retry loading earlier messages' : 'Load earlier messages';
  chatHistoryStatus.textContent = view.historyError ? 'Could not load earlier messages.'
    : view.before === null && view.latestId ? 'Beginning of conversation' : '';
}

function updateChatEmptyState(view) {
  chatEmptyState.hidden = view.rows.size > 0 || view.before !== null;
  if (!chatEmptyState.hidden) {
    chatEmptyState.textContent = view.recipientId ? 'No direct messages yet.' : 'No messages yet. Start the conversation.';
  }
}

function preserveChatPosition(change, removedIds = new Set()) {
  const viewportTop = chatMessages.getBoundingClientRect().top;
  const rows = chatRows.children;
  let first = 0;
  let end = rows.length;
  while (first < end) {
    const middle = Math.floor((first + end) / 2);
    if (rows[middle].getBoundingClientRect().bottom > viewportTop) end = middle;
    else first = middle + 1;
  }
  while (rows[first] && removedIds.has(Number(rows[first].dataset.messageId))) first += 1;
  const anchor = rows[first];
  const top = anchor?.getBoundingClientRect().top;
  change();
  if (anchor) chatMessages.scrollTop += anchor.getBoundingClientRect().top - top;
}

function insertChatRows(view, messages, earlier = false) {
  const fragment = document.createDocumentFragment();
  for (const message of messages) {
    if (view.rows.has(message.id)) continue;
    const row = makeChatMessageRow(message, view);
    row.dataset.messageId = message.id;
    view.rows.set(message.id, row);
    fragment.appendChild(row);
  }
  if (earlier) chatRows.prepend(fragment);
  else chatRows.appendChild(fragment);
}

async function fetchChatPage(view, params) {
  const response = await fetch(chatMessagesUrl(view, params), {
    headers: getAuthHeaders(),
    cache: 'no-store',
  });
  if (!response.ok) {
    const error = new Error('Failed to load chat.');
    error.status = response.status;
    throw error;
  }
  return response.json();
}

async function loadEarlierChatMessages(view) {
  if (!view.before || view.historyLoading || view !== chatView || !chatIsVisible()) return;
  view.historyLoading = true;
  view.historyError = false;
  preserveChatPosition(() => updateChatHistoryControls(view));
  try {
    await view.loading;
    if (view !== chatView || !chatIsVisible()) return;
    const page = await fetchChatPage(view, { before: view.before });
    if (view !== chatView) return;
    preserveChatPosition(() => {
      insertChatRows(view, page.messages, true);
      view.before = page.hasMore ? page.messages[0].id : null;
      if (view.before === null && document.activeElement === chatLoadEarlier) {
        chatMessages.focus({ preventScroll: true });
      }
      updateChatEmptyState(view);
      updateChatHistoryControls(view);
    });
  } catch (error) {
    view.historyError = true;
  } finally {
    view.historyLoading = false;
    if (view === chatView) {
      preserveChatPosition(() => updateChatHistoryControls(view));
    }
  }
}

async function loadChatMessages() {
  const view = chatView;
  if (!view.rows || view.historyLoading || !localStorage.getItem('token')) return;
  if (view.loading) return view.loading;
  view.loading = refreshChatMessages(view);
  try {
    await view.loading;
  } finally {
    view.loading = null;
  }
}

async function refreshChatMessages(view) {
  try {
    if (view.changeCursor === null) {
      const page = await fetchChatPage(view, { page: 1 });
      if (view !== chatView) return;
      updateDmReceipts(view, page);
      insertChatRows(view, page.messages);
      view.latestId = page.messages.at(-1)?.id ?? 0;
      view.before = page.hasMore ? page.messages[0].id : null;
      view.changeCursor = page.changeCursor;
      updateChatHistoryControls(view);
      updateChatEmptyState(view);
      scrollChatToLatest(view);
    } else {
      // Catch up after a reconnect while leaving time for other chat actions.
      for (let batch = 0; batch < 4; batch += 1) {
        const page = await fetchChatPage(view, { after: view.latestId, changesSince: view.changeCursor });
        if (view !== chatView) return;
        applyChatUpdates(view, page);
        if ((!page.hasMore && !page.hasMoreChanges) || view.historyLoading || !chatIsVisible()) break;
      }
    }
    markCurrentDmRead(view);
    if (!chatSending.has(view.key)) setChatConnectionStatus('Auto-refreshing');
  } catch (error) {
    if (view !== chatView) return;
    if (error.status === 404 && !view.recipientId && view.room.id) {
      openChatView();
      chatRoomStatus.textContent = `${view.room.name} is no longer available.`;
      return;
    }
    console.error('Failed to load chat messages:', error);
    setChatConnectionStatus('Reconnecting…', true);
    if (view.changeCursor === null) chatEmptyState.textContent = 'Chat could not be loaded. Retrying…';
  }
}

function applyChatUpdates(view, page) {
  updateDmReceipts(view, page);
  const wasEmpty = view.latestId === 0;
  view.latestId = page.messages.at(-1)?.id ?? view.latestId;
  view.changeCursor = page.changeCursor;
  if (!page.messages.length && !page.updates.length) return;

  const stickToLatest = chatIsNearLatest();
  const removedIds = new Set(page.updates.filter((update) => update.removed).map((update) => update.messageId));
  const update = () => {
    insertChatRows(view, page.messages);
    for (const message of page.messages) {
      if (!stickToLatest) view.unseen.add(message.id);
    }
    for (const { messageId, removed } of page.updates) {
      const row = view.rows.get(messageId);
      if (removed) {
        row?.remove();
        view.rows.delete(messageId);
        view.unseen.delete(messageId);
        view.pendingReceipts.delete(messageId);
        for (const quote of chatRows.querySelectorAll(`[data-reply-to="${messageId}"]`)) {
          quote.textContent = 'Original message unavailable';
        }
        chatSearchResults.replaceChildren();
        if (view.search) {
          view.search = null;
          chatSearchStatus.textContent = 'Run the search again to refresh these results.';
          chatSearchMore.hidden = true;
        }
        if (view.reply?.id === messageId) setChatReply(view, null);
      } else {
        const report = row?.querySelector('[data-chat-report]');
        if (report) {
          report.textContent = 'Reported';
          report.disabled = true;
        }
      }
    }
    updateChatEmptyState(view);
    if (wasEmpty) updateChatHistoryControls(view);
  };

  if (stickToLatest) {
    update();
    scrollChatToLatest(view);
  } else {
    if (removedIds.size || !chatEmptyState.hidden) preserveChatPosition(update, removedIds);
    else update();
    updateChatNewMessages(view);
  }
}

function updateDmReceipts(view, page) {
  if (!view.recipientId) return;
  view.readThrough = Math.max(view.readThrough, page.readThrough ?? 0);
  const through = page.peerReadThrough ?? 0;
  if (through <= view.peerReadThrough) return;
  view.peerReadThrough = through;
  for (const [id, receipt] of view.pendingReceipts) {
    if (id > through) continue;
    receipt.textContent = 'Read';
    view.pendingReceipts.delete(id);
  }
}

async function markCurrentDmRead(view) {
  if (view !== chatView || !view.recipientId || !chatIsVisible() || !document.hasFocus() ||
      document.hidden || chatSearch.open || view.markingRead || !chatIsNearLatest() ||
      view.latestId <= view.readThrough) return;
  const throughId = view.latestId;
  view.markingRead = true;
  try {
    const response = await fetch(`${chatMessagesUrl(view)}/read`, {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ throughId }),
    });
    if (response.ok) {
      view.readThrough = Math.max(view.readThrough, throughId);
      if (view === chatView) loadDirectConversations();
    }
  } catch (error) {
    console.error('Could not sync DM read status:', error);
  } finally {
    view.markingRead = false;
  }
}

async function loadChatSearch(view) {
  const search = view.search;
  if (!search || search.loading) return;
  search.loading = true;
  chatSearchMore.hidden = true;
  chatSearchStatus.textContent = 'Searching…';
  try {
    const page = await fetchChatPage(view, search.before ? { q: search.query, before: search.before } : { q: search.query });
    if (view !== chatView || view.search !== search) return;
    for (const message of page.messages.slice().reverse()) {
      const row = document.createElement('li');
      const heading = document.createElement('strong');
      heading.textContent = `${message.username} · ${formatChatTimestamp(message.created_at)}`;
      const body = document.createElement('div');
      body.className = 'chat-search-result';
      body.textContent = message.message;
      row.append(heading, body, makeChatAction('Reply', () => {
        chatSearch.open = false;
        setChatReply(view, message, true);
      }));
      chatSearchResults.appendChild(row);
    }
    search.before = page.hasMore ? page.messages[0].id : null;
    chatSearchMore.hidden = !search.before;
    chatSearchStatus.textContent = chatSearchResults.childElementCount ? '' : 'No matching messages.';
  } catch (error) {
    if (view !== chatView || view.search !== search) return;
    chatSearchStatus.textContent = 'Search failed. Try again.';
    chatSearchMore.hidden = !search.before;
  } finally {
    search.loading = false;
  }
}

async function sendChatMessage() {
  if (!isLoggedIn() || !chatInput) return;
  const view = chatView;
  const { recipientId, key, reply } = view;
  const draft = chatInput.value;
  const message = draft.trim();
  if (!message || chatSending.has(key)) return;

  chatDrafts.set(key, draft);
  chatSending.add(key);
  syncChatComposer();
  setChatConnectionStatus('Sending…');
  try {
    const response = await fetch(chatMessagesUrl(view), {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ message, replyTo: reply?.id }),
    });

    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.message || 'Failed to send message.');
    }

    if (chatDrafts.get(key) === draft) {
      chatDrafts.delete(key);
      if (chatView.key === key) chatInput.value = '';
    }
    if (view.reply === reply) setChatReply(view, null);
    if (recipientId) loadDirectConversations();

    const activeView = chatView;
    if (activeView.key === key && chatIsVisible()) {
      await activeView.loading;
      if (activeView === chatView && chatIsVisible()) {
        chatInput.focus({ preventScroll: true });
        loadChatMessages();
      }
    }
  } catch (error) {
    console.error('❌ Failed to send chat message:', error);
    if (chatView.key === key && chatIsVisible()) {
      showConfirmationPopup(`❌ ${escapeHtml(error.message || 'Failed to send message.')}`);
      setChatConnectionStatus('Message not sent', true);
    }
  } finally {
    chatSending.delete(key);
    syncChatComposer();
  }
}

function updateActiveConversation() {
  chatConversationList?.querySelectorAll('[data-recipient-id]').forEach((button) => {
    button.setAttribute('aria-current', String(button.dataset.recipientId === chatView.recipientId));
  });
}

function renderDirectConversations(conversations) {
  if (!conversations.length) {
    chatConversationList.innerHTML = '<li class="chat-inbox-state">Start a conversation from a member’s map pin or profile.</li>';
    return;
  }

  chatConversationList.replaceChildren(...conversations.map((member) => {
    const row = document.createElement('li');
    row.className = 'chat-conversation-row';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chat-conversation-open';
    button.dataset.recipientId = member.userID;
    button.textContent = member.username || member.userID;
    if (member.unreadCount) {
      const badge = document.createElement('span');
      badge.className = 'chat-unread-count';
      badge.textContent = member.unreadCount > 99 ? '99+' : String(member.unreadCount);
      badge.setAttribute('aria-label', `${member.unreadCount} unread messages`);
      button.appendChild(badge);
    }
    button.addEventListener('click', () => openChatView(member));
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'chat-conversation-close';
    close.setAttribute('aria-label', `Close direct message with ${member.username || member.userID}`);
    close.title = 'Close DM';
    close.innerHTML = '<i class="fa-solid fa-xmark" aria-hidden="true"></i>';
    close.addEventListener('click', () => closeDirectConversation(member, close));
    row.append(button, close);
    return row;
  }));
  updateActiveConversation();
}

async function closeDirectConversation(member, button) {
  const recipientId = String(member?.userID || '');
  if (!canMessageMember(recipientId) || button.disabled) return;
  button.disabled = true;
  try {
    const response = await fetch(`/api/chat/direct/${encodeURIComponent(recipientId)}`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
    });
    const result = await parseResponsePayload(response);
    if (!response.ok && response.status !== 404) {
      throw new Error(result.message || 'Could not close this DM.');
    }
    inboxRenderKey = null;
    if (chatView.recipientId === recipientId) openChatView();
    await loadDirectConversations();
    chatActionStatus.textContent = `Closed DM with ${member.username || recipientId}. Your message history was kept.`;
  } catch (error) {
    chatActionStatus.textContent = error.message || 'Could not close this DM.';
  } finally {
    button.disabled = false;
  }
}

function renderDmMemberResults(members) {
  chatNewDmResults.hidden = false;
  chatNewDmResults.replaceChildren(...members.map((member) => {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = member.username || member.userID;
    button.addEventListener('click', () => {
      chatNewDmForm.reset();
      chatNewDmResults.hidden = true;
      chatNewDmStatus.textContent = '';
      openChatView(member);
    });
    row.appendChild(button);
    return row;
  }));
  chatNewDmStatus.textContent = members.length ? `${members.length} member${members.length === 1 ? '' : 's'} found.` : 'No matching members.';
}

async function searchDmMembers() {
  const query = chatNewDmInput.value.trim();
  const version = ++dmMemberSearchVersion;
  if (query.length < 2) {
    chatNewDmResults.hidden = true;
    chatNewDmResults.replaceChildren();
    chatNewDmStatus.textContent = query ? 'Enter at least 2 characters.' : '';
    return;
  }
  chatNewDmStatus.textContent = 'Finding members…';
  try {
    const response = await fetch(`/api/chat/direct/members?${new URLSearchParams({ q: query })}`, {
      headers: getAuthHeaders(),
      cache: 'no-store',
    });
    const result = await parseResponsePayload(response);
    if (version !== dmMemberSearchVersion) return;
    if (!response.ok) throw new Error(result.message || 'Could not find members.');
    renderDmMemberResults(result);
  } catch (error) {
    if (version !== dmMemberSearchVersion) return;
    chatNewDmResults.hidden = true;
    chatNewDmStatus.textContent = error.message || 'Could not find members.';
  }
}

chatNewDmForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  clearTimeout(dmMemberSearchTimer);
  searchDmMembers();
});
chatNewDmInput?.addEventListener('input', () => {
  clearTimeout(dmMemberSearchTimer);
  dmMemberSearchTimer = setTimeout(searchDmMembers, 250);
});

function renderChatRooms() {
  const activeRoom = chatView.recipientId ? null : chatView.room?.id;
  const key = JSON.stringify([chatRooms, activeRoom, canManageChatRooms]);
  if (key === chatRoomRenderKey) return;
  chatRoomRenderKey = key;
  chatRoomForm.hidden = !canManageChatRooms;
  const rooms = chatRooms.length ? chatRooms : [{ id: 0, name: 'Robo Lounge' }];
  chatRoomList.replaceChildren(...rooms.map((room) => {
    const row = document.createElement('li');
    const open = makeChatAction(room.name, () => openChatView(null, room));
    open.setAttribute('aria-current', String(room.id === activeRoom));
    row.appendChild(open);
    if (canManageChatRooms && room.id) {
      const remove = makeChatAction('Delete', () => deleteChatRoom(room, remove));
      remove.setAttribute('aria-label', `Delete room ${room.name}`);
      row.appendChild(remove);
    }
    return row;
  }));
}

async function loadChatRooms() {
  if (chatRoomsLoading) return;
  chatRoomsLoading = true;
  const revision = chatRoomsRevision;
  try {
    const response = await fetch('/api/chat/rooms', { headers: getAuthHeaders(), cache: 'no-store' });
    if (!response.ok) throw new Error('Could not load chat rooms.');
    const rooms = await response.json();
    if (revision !== chatRoomsRevision) return;
    chatRooms = rooms;
    renderChatRooms();
  } catch (error) {
    if (!chatRooms.length) chatRoomStatus.textContent = error.message;
  } finally {
    chatRoomsLoading = false;
  }
}

async function changeChatRoom(url, method, body) {
  const response = await fetch(url, {
    method,
    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  const result = await parseResponsePayload(response);
  if (!response.ok) throw new Error(result.message || 'Could not update the chat room.');
  return result;
}

async function createChatRoom(event) {
  event.preventDefault();
  const name = chatRoomName.value.trim();
  const submit = chatRoomForm.querySelector('[type="submit"]');
  if (!name || submit.disabled) return;
  submit.disabled = true;
  try {
    const room = await changeChatRoom('/api/chat/rooms', 'POST', { name });
    chatRoomsRevision += 1;
    chatRooms = [...(chatRooms.length ? chatRooms : [{ id: 0, name: 'Robo Lounge' }]), room];
    chatRoomForm.reset();
    openChatView(null, room);
    chatRoomStatus.textContent = `Created ${room.name}.`;
  } catch (error) {
    chatRoomStatus.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

async function deleteChatRoom(room, button) {
  if (!window.confirm(`Delete the chat room “${room.name}” for everyone?`)) return;
  button.disabled = true;
  try {
    await changeChatRoom(`/api/chat/rooms/${room.id}`, 'DELETE');
    chatRoomsRevision += 1;
    chatRooms = chatRooms.filter((entry) => entry.id !== room.id);
    if (!chatView.recipientId && chatView.room.id === room.id) openChatView();
    renderChatRooms();
    chatRoomStatus.textContent = `Deleted ${room.name}.`;
  } catch (error) {
    chatRoomStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function loadDirectConversations() {
  if (!chatConversationList || inboxLoading) return;
  inboxLoading = true;
  try {
    const response = await fetch('/api/chat/direct', { headers: getAuthHeaders() });
    if (!response.ok) throw new Error('Failed to load direct conversations.');
    const members = await response.json();
    const renderKey = JSON.stringify(members);
    if (renderKey === inboxRenderKey) return;
    inboxRenderKey = renderKey;
    renderDirectConversations(members);
  } catch (error) {
    if (inboxRenderKey === null) {
      chatConversationList.innerHTML = '<li class="chat-inbox-state">Could not load conversations. Retrying…</li>';
    }
  } finally {
    inboxLoading = false;
  }
}

async function pingChatPresence() {
  const token = localStorage.getItem('token');
  if (!token) return;
  try {
    await fetch('/api/chat/ping', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    console.error('❌ Failed to ping presence:', error);
  }
}

async function loadChatPresence() {
  const token = localStorage.getItem('token');
  const onlineList = document.getElementById('chatOnlineList');
  const onlineCount = document.getElementById('chatOnlineCount');
  if (!token || !onlineList) return;

  try {
    const response = await fetch('/api/chat/presence', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error('Failed to load presence.');
    const data = await response.json();

    onlineList.innerHTML = '';

    const online = data.online || [];
    if (onlineCount) onlineCount.textContent = String(online.length);
    if (!online.length) {
      const li = document.createElement('li');
      li.className = 'chat-list-empty';
      li.textContent = 'No one online';
      onlineList.appendChild(li);
    } else {
      online.forEach((u) => {
        const li = document.createElement('li');
        const name = document.createElement('span');
        name.className = 'rps-online-name';
        name.textContent = u.username || u.userID;
        li.title = `${name.textContent} is online`;
        li.appendChild(name);
        if (canMessageMember(String(u.userID))) {
          const directMessage = makeChatAction('Message', () => openChatView(u));
          directMessage.setAttribute('aria-label', `Direct message ${name.textContent}`);
          const challenge = makeChatAction('RPS', () => openRpsChallengeDialog(u));
          challenge.setAttribute('aria-label', `Challenge ${name.textContent} to rock paper scissors`);
          li.append(directMessage, challenge);
        }
        onlineList.appendChild(li);
      });
    }
  } catch (error) {
    console.error('❌ Failed to load presence:', error);
  }
}

function startChatPolling() {
  if (chatPollingIntervalId) return;
  chatPollingIntervalId = setInterval(() => {
    if (chatIsVisible()) {
      loadChatMessages();
    }
  }, 2000);
}

async function refreshChatSidebar() {
  loadChatRooms();
  loadDirectConversations();
  if (chatView.recipientId) return;
  await pingChatPresence();
  if (!chatView.recipientId && chatIsVisible()) loadChatPresence();
}

function startChatPresencePolling() {
  if (chatPresenceIntervalId) return;
  chatPresenceIntervalId = setInterval(() => {
    if (chatIsVisible()) refreshChatSidebar();
  }, 10000);
}

function showSubmissionRewardModal(submission) {
  const existingModal = document.getElementById('submissionRewardModal');
  if (existingModal) existingModal.remove();

  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';
  modalOverlay.id = 'submissionRewardModal';

  const modalBox = document.createElement('div');
  modalBox.className = 'modal-box';
  modalBox.innerHTML = `
    <h2>Review Quest</h2>
    <p style="margin-bottom: 8px;">${escapeHtml(submission.title)}</p>
    <input type="number" id="rewardVoltsInput" placeholder="Volts to award" min="0" style="margin:6px 0; width: 100%; padding: 6px;">
    <div class="modal-buttons" style="flex-wrap: wrap;">
      <button class="confirm-button" id="confirmReward">Complete Quest</button>
      <button class="cancel-button" id="failQuest">Fail Quest</button>
      <button class="cancel-button" id="cancelReward">Cancel</button>
    </div>
  `;

  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  const close = () => modalOverlay.remove();
  const completeButton = modalBox.querySelector('#confirmReward');
  const failButton = modalBox.querySelector('#failQuest');
  const cancelButton = modalBox.querySelector('#cancelReward');
  const buttons = [completeButton, failButton, cancelButton];
  const reviewUrl = `/api/admin/submissions/${submission.submission_id}`;

  async function reviewQuest(action, body) {
    buttons.forEach((button) => { button.disabled = true; });
    const result = await adminActionRequest(`${reviewUrl}/${action}`, {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body,
    });
    if (result.ok) {
      close();
      loadAdminPage();
    } else {
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  cancelButton.addEventListener('click', close);
  failButton.addEventListener('click', () => {
    customConfirm('Fail this quest and remove it from pending review? No Volts or XP will be awarded.', () => reviewQuest('fail'));
  });
  completeButton.addEventListener('click', () => {
    const rewardAmount = Number(modalBox.querySelector('#rewardVoltsInput').value);
    if (!Number.isFinite(rewardAmount) || rewardAmount < 0) {
      showConfirmationPopup('❌ Please enter a valid volts amount.');
      return;
    }

    reviewQuest('complete', JSON.stringify({ rewardAmount }));
  });
}

async function fetchQuestStatus() {
  const token = localStorage.getItem('token');
  const questStatusValue = document.getElementById('questStatusValue');
  if (!token || !questStatusValue) return;

  try {
    const response = await fetch('/api/quest-status', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error('Failed to fetch quest status.');

    const data = await response.json();
    const statusMap = {
      no_quest: 'No Quest',
      active_quest: 'Active Quest',
      awaiting_submission: 'Waiting on admin to mark complete',
    };
    questStatusValue.textContent = `Quest Status: ${statusMap[data.status] || 'Unknown'}`;
  } catch (error) {
    console.error('❌ Failed to fetch quest status:', error);
    questStatusValue.textContent = 'Quest Status: Error';
  }
}

async function addAdminButton(userActionContainer, logoutButton) {
  try {
    const isAdmin = await checkCurrentUserIsAdmin();
    if (!isAdmin) return;

    const adminButton = document.createElement('button');
    adminButton.innerHTML = buildButtonIconMarkup('fa-solid fa-screwdriver-wrench', 'Admin');
    adminButton.className = 'btn text-sm font-bold';
    adminButton.style.height = '24px';
    adminButton.style.width = '110px';
    adminButton.style.lineHeight = '24px';
    adminButton.style.padding = '0 12px';
    adminButton.style.textAlign = 'center';

    adminButton.addEventListener('click', async () => {
      startAdminPolling();
      await openAdminSection(DEFAULT_ADMIN_PANEL);
    });

    if (logoutButton && userActionContainer.contains(logoutButton)) {
      userActionContainer.insertBefore(adminButton, logoutButton);
    } else {
      userActionContainer.appendChild(adminButton);
    }
  } catch (error) {
    console.error('❌ Failed to check admin status:', error);
  }
}

function buildButtonIconMarkup(iconClassNames, label) {
  return `<span class="btn-icon-content"><i class="${iconClassNames}" aria-hidden="true"></i><span>${label}</span></span>`;
}


/**
 * Replace the login form with 2 stacked buttons (INVENTORY + LOGOUT).
 */
function showPostLoginButtons() {
  console.log('🔄 Replacing login form with INVENTORY + LOGOUT buttons...');

  // Hide login inputs & labels
  const usernameInput = document.getElementById('loginUsername');
  const passwordInput = document.getElementById('loginPassword');
  const loginButton = document.getElementById('submitLogin');
  const discordLoginButton = document.getElementById('discordLoginButton');
  const usernameLabel = document.querySelector('label[for="loginUsername"]');
  const passwordLabel = document.querySelector('label[for="loginPassword"]');
  const voltMenuContainer = document.getElementById('voltMenuContainer');

  if (usernameInput) usernameInput.style.display = 'none';
  if (passwordInput) passwordInput.style.display = 'none';
  if (usernameLabel) usernameLabel.style.display = 'none';
  if (passwordLabel) passwordLabel.style.display = 'none';
  if (loginButton) loginButton.style.display = 'none';
  if (discordLoginButton) discordLoginButton.style.display = 'none';
  if (loginForm) loginForm.style.display = 'none';

  const loginModal = document.getElementById('loginModal');
  const loginModalCard = loginModal?.firstElementChild;
  if (loginModal) loginModal.classList.add('logged-in-mode');
  if (loginModalCard) loginModalCard.classList.add('logged-in-header');

  // Create a container for the two buttons, top-right corner
  const userActionContainer = document.createElement('div');
  userActionContainer.id = 'userButtons';
  userActionContainer.style.display = 'flex';
  userActionContainer.style.flexDirection = 'column';
  userActionContainer.style.alignItems = 'flex-end';
  userActionContainer.style.gap = '4px';

  // ========== USER AVATAR ==========
  const userAvatar = document.createElement('img');
  userAvatar.id = 'userActionAvatar';
  userAvatar.className = 'user-action-avatar';
  userAvatar.alt = 'Your Discord avatar';
  userActionContainer.appendChild(userAvatar);

  // ========== MY STATS BUTTON ==========
  const myStatsButton = document.createElement('button');
  myStatsButton.innerHTML = buildButtonIconMarkup('fa-solid fa-chart-simple', 'My Stats');
  myStatsButton.className = 'btn text-sm font-bold';
  myStatsButton.style.height = '24px';
  myStatsButton.style.width = '110px';
  myStatsButton.style.lineHeight = '24px';
  myStatsButton.style.padding = '0 12px';
  myStatsButton.style.textAlign = 'center';

  myStatsButton.addEventListener('click', () => {
    showSection('myStatsSection');
    loadMyStats();
  });

  // ========== INVENTORY BUTTON ==========
  const inventoryButton = document.createElement('button');
  inventoryButton.innerHTML = buildButtonIconMarkup('fa-solid fa-box-open', 'Inventory');
  inventoryButton.className = 'btn text-sm font-bold';
  inventoryButton.style.height = '24px';
  inventoryButton.style.width = '110px'; // Ensure consistent width
  inventoryButton.style.lineHeight = '24px';
  inventoryButton.style.padding = '0 12px';
  inventoryButton.style.textAlign = 'center';

  // On click, fetch inventory & show the inventory page
  inventoryButton.addEventListener('click', () => {
    if (typeof fetchInventory === 'function') {
      fetchInventory();
    }
    if (typeof showSection === 'function') {
      showSection('inventorySection');
    }
  });

  // ========== USER PROFILE BUTTON ==========
  const userProfileButton = document.createElement('button');
  userProfileButton.innerHTML = buildButtonIconMarkup('fa-solid fa-user', 'Profile');
  userProfileButton.className = 'btn text-sm font-bold';
  userProfileButton.style.height = '24px';
  userProfileButton.style.width = '110px';
  userProfileButton.style.lineHeight = '24px';
  userProfileButton.style.padding = '0 12px';
  userProfileButton.style.textAlign = 'center';

  userProfileButton.addEventListener('click', () => {
    const localUserId = localStorage.getItem('discordUserID');
    const localUsername = localStorage.getItem('username');
    if (typeof showSection === 'function') {
      showSection('userProfileSection', {
        profileUserId: localUserId,
        profileRoutePath: localUsername
          ? `username/${encodeURIComponent(localUsername)}`
          : (localUserId ? encodeURIComponent(localUserId) : null),
      });
    }
    fetchUserHoldings();
    fetchVoltBalance();
    fetchQuestStatus();
  });

  // ========== CHAT BUTTON ==========
  const chatButton = document.createElement('button');
  chatButton.innerHTML = buildButtonIconMarkup('fa-solid fa-comments', 'Chat');
  chatButton.className = 'btn text-sm font-bold';
  chatButton.style.height = '24px';
  chatButton.style.width = '110px';
  chatButton.style.lineHeight = '24px';
  chatButton.style.padding = '0 12px';
  chatButton.style.textAlign = 'center';

  chatButton.addEventListener('click', () => openChatView());

  // ========== MAP BUTTON ==========
  const mapButton = document.createElement('button');
  mapButton.innerHTML = buildButtonIconMarkup('fa-solid fa-map', 'Map');
  mapButton.className = 'btn text-sm font-bold';
  mapButton.style.height = '24px';
  mapButton.style.width = '110px';
  mapButton.style.lineHeight = '24px';
  mapButton.style.padding = '0 12px';
  mapButton.style.textAlign = 'center';

  mapButton.addEventListener('click', () => {
    if (typeof showSection === 'function') {
      showSection('mapSection');
    }
    loadMemberMap();
  });

  // ========== LOGOUT BUTTON ==========
  const logoutButton = document.createElement('button');
  logoutButton.innerHTML = buildButtonIconMarkup('fa-solid fa-right-from-bracket', 'Logout');
  logoutButton.className = 'btn text-sm font-bold';
  logoutButton.style.height = '24px';
  logoutButton.style.width = '110px'; // Matches Inventory button width
  logoutButton.style.lineHeight = '24px';
  logoutButton.style.padding = '0 12px';
  logoutButton.style.textAlign = 'center';

  logoutButton.addEventListener('click', () => {
    console.log('🚪 Logging out...');
    localStorage.removeItem('token'); // Remove token
    localStorage.removeItem('discordUserID');
    location.reload(); // Reload page to reset UI
  });

  // Add both buttons to the container
  userActionContainer.appendChild(myStatsButton);
  userActionContainer.appendChild(inventoryButton);
  userActionContainer.appendChild(userProfileButton);
  userActionContainer.appendChild(mapButton);
  userActionContainer.appendChild(chatButton);
  userActionContainer.appendChild(logoutButton);
  addAdminButton(userActionContainer, logoutButton);

  // Attach to the DOM
  if (voltMenuContainer && voltMenuContainer.parentNode) {
    voltMenuContainer.parentNode.insertBefore(userActionContainer, voltMenuContainer);
  } else {
    document.body.appendChild(userActionContainer);
  }

  const loggedInUserId = localStorage.getItem('discordUserID');
  hydrateUserAvatar(loggedInUserId, userAvatar);

  // ✅ Show the Volt menu only after login
  if (voltMenuContainer) voltMenuContainer.style.display = 'block';

  // Fetch the user's Volt balance
  fetchVoltBalance();
  fetchQuestStatus();
}

document.addEventListener('DOMContentLoaded', () => {
  const voltMenuContainer = document.getElementById('voltMenuContainer');
  const voltMenu = document.getElementById('voltMenu');
  const toggleVoltMenu = document.getElementById('toggleVoltMenu');

  // Hide Volt menu initially
  if (voltMenuContainer) voltMenuContainer.style.display = 'none';

  const token = localStorage.getItem('token');

  if (token) {
    console.log('✅ User is logged in, showing Volt menu.');
    if (voltMenuContainer) voltMenuContainer.style.display = 'block';

    if (toggleVoltMenu && voltMenu) {
      toggleVoltMenu.addEventListener('click', () => {
        console.log('🔄 Toggling Volt menu');
        voltMenu.style.display =
          voltMenu.style.display === 'block' ? 'none' : 'block';
      });
    }

    fetchVoltBalance(); // Fetch balance after login
  } else {
    console.log('🔒 User is not logged in, hiding Volt menu.');
  }
});

initAdminToggles();

async function loadSectionDataForRoute(sectionId, routeParts = []) {
  const routePath = routeParts.join('/');

  if (sectionId === 'leaderboard') {
    showLeaderboardButton?.click();
  } else if (sectionId === 'adminList') {
    showAdminListButton?.click();
  } else if (sectionId === 'shop') {
    showShopButton?.click();
  } else if (sectionId === 'rafflesSection') {
    showRafflesButton?.click();
  } else if (sectionId === 'jobList') {
    fetchJobs();
  } else if (sectionId === 'giveawayList') {
    fetchGiveaways();
  } else if (sectionId === 'dailyTasksPage') {
    startCountdownTimer();
  } else if (sectionId === 'consoleSection') {
    fetchAndDisplayConsoleLogs();
    startConsoleUpdates();
  } else if (sectionId === 'robotOilSection') {
    showRobotOilMarket();
  } else if (sectionId === 'inventorySection') {
    await fetchUserInventoryByProfileRoute(routePath);
  } else if (sectionId === 'mapSection') {
    loadMemberMap();
  } else if (sectionId === 'userProfileSection') {
    await fetchUserHoldingsByProfileRoute(routePath);
    fetchVoltBalance();
    fetchQuestStatus();
  } else if (sectionId === 'chatSection') {
    openChatView();
  } else if (sectionId === 'myStatsSection') {
    loadMyStats();
  }
}

async function syncSectionFromHash() {
  if (!isLoggedIn()) {
    const pathRoute = getPathRouteState();
    const hashSection = HASH_TO_SECTION[window.location.hash.replace(/^#/, '').trim().split('/')[0] || ''];
    if (pathRoute || AUTH_REQUIRED_SECTIONS.has(hashSection)) {
      showSection('landingPage');
      return;
    }
  }

  const rawHash = window.location.hash.replace(/^#/, '').trim();
  if (!rawHash) {
    const pathRoute = getPathRouteState();
    if (pathRoute) {
      showSection(pathRoute.sectionId, {
        updateHash: false,
        profileRoutePath: pathRoute.sectionId === 'userProfileSection' && pathRoute.routeParts.length
          ? pathRoute.routeParts.join('/')
          : null,
        inventoryRoutePath: pathRoute.sectionId === 'inventorySection' && pathRoute.routeParts.length
          ? pathRoute.routeParts.join('/')
          : '',
      });

      await loadSectionDataForRoute(pathRoute.sectionId, pathRoute.routeParts);
      return;
    }
    showSection('landingPage');
    return;
  }
  const [sectionHash, ...routeParts] = rawHash.split('/');
  const routeArg = routeParts[0] || '';
  const normalizedHash = sectionHash || SECTION_HASHES.landingPage;
  const sectionId = HASH_TO_SECTION[normalizedHash];

  if (!sectionId) {
    showSection('landingPage');
    return;
  }

  if (sectionId === ADMIN_ROUTE_SECTION) {
    const panelId = HASH_TO_ADMIN_PANEL[routeArg] || DEFAULT_ADMIN_PANEL;
    const opened = await openAdminSection(panelId, { updateHash: false });
    if (opened) startAdminPolling();
    return;
  }

  showSection(sectionId, {
    updateHash: false,
    profileRoutePath: sectionId === 'userProfileSection' && routeParts.length
      ? routeParts.join('/')
      : null,
  });

  await loadSectionDataForRoute(sectionId, routeParts);
}

window.addEventListener('hashchange', () => {
  syncSectionFromHash();
});

async function fetchVoltBalance() {
  try {
    const token = localStorage.getItem("token");

    if (!token) {
      console.warn("🚨 No token found. User might not be logged in.");
      return;
    }

    const response = await fetch("/api/volt-balance", {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch Volt balance: ${response.statusText}`);
    }

    const { wallet, totalBalance } = await response.json();
    const solarianBalanceEl = document.getElementById("solarianBalance");

    if (solarianBalanceEl) {
      solarianBalanceEl.textContent = `Volt Balance: ${totalBalance}`;
    }

    const userProfileSolarian = document.getElementById('userProfileSolarianValue');
    if (userProfileSolarian) {
      userProfileSolarian.textContent = `Volt Balance: ${totalBalance}`;
    }

    console.log("✅ Volt Balance Updated:", { wallet, totalBalance });

  } catch (error) {
    console.error("❌ Error fetching Volt balance:", error);
    const solarianBalanceEl = document.getElementById("solarianBalance");
    if (solarianBalanceEl) {
      solarianBalanceEl.textContent = "Volt Balance: Error";
    }

    const userProfileSolarian = document.getElementById('userProfileSolarianValue');
    if (userProfileSolarian) {
      userProfileSolarian.textContent = 'Volt Balance: Error';
    }
  }
}

function safeText(value, fallback = 'Unknown') {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  return String(value);
}

async function parseResponsePayload(response) {
  const responseText = await response.text();
  if (!responseText) return {};

  try {
    return JSON.parse(responseText);
  } catch (error) {
    return {
      message: responseText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() ||
        `Unexpected ${response.status} response from server.`,
    };
  }
}

function getProfileDetailValue(source, keys, fallback = 'Not provided yet.') {
  for (const key of keys) {
    const value = source?.[key];
    if (Array.isArray(value)) {
      const joinedValue = value
        .map((entry) => safeText(entry, '').trim())
        .filter(Boolean)
        .join(', ');
      if (joinedValue) return joinedValue;
      continue;
    }

    const normalizedValue = safeText(value, '').trim();
    if (normalizedValue) return normalizedValue;
  }
  return fallback;
}

function renderAboutMeHtml(value) {
  const normalizedValue = safeText(value, '').trim();
  if (!normalizedValue) return 'Not provided yet.';

  const urlPattern = /((?:https?:\/\/|www\.)[^\s<]+)/gi;
  const singleUrlPattern = /^(?:https?:\/\/|www\.)[^\s<]+$/i;
  return normalizedValue
    .split(urlPattern)
    .map((part) => {
      if (!part) return '';
      if (!singleUrlPattern.test(part)) {
        return escapeHtml(part);
      }

      const href = part.startsWith('www.') ? `https://${part}` : part;
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" class="link">${escapeHtml(part)}</a>`;
    })
    .join('');
}

function renderUserProfileDetails(holder) {
  const aboutMeEl = document.getElementById('userProfileAboutMe');
  const specialtiesEl = document.getElementById('userProfileSpecialties');
  const locationEl = document.getElementById('userProfileLocation');
  const username = safeText(holder?.username, '').trim();
  const twitterHandle = safeText(holder?.twitterHandle, '').trim().replace(/^@+/, '');
  const wallets = Array.isArray(holder?.wallets) ? holder.wallets : [];
  const walletAddress = safeText(holder?.primaryWalletAddress || holder?.walletAddress, '').trim();
  const aboutMe = getProfileDetailValue(
    holder,
    ['aboutMe', 'about', 'about_me', 'bio', 'description'],
    ''
  );
  const specialties = getProfileDetailValue(
    holder,
    ['specialties', 'specialty', 'skills', 'interests'],
    ''
  );
  const location = getProfileDetailValue(
    holder,
    ['location', 'city', 'country', 'region'],
    ''
  );

  currentProfileDetails = { username, aboutMe, specialties, location, twitterHandle, wallets, walletAddress };

  if (aboutMeEl) {
    aboutMeEl.innerHTML = renderAboutMeHtml(aboutMe);
  }

  if (specialtiesEl) {
    specialtiesEl.textContent = specialties || 'Not provided yet.';
  }

  if (locationEl) {
    locationEl.textContent = location || 'Not provided yet.';
  }
}

async function renderUserProfileProgression(userId, expectedVersion = profileLoadVersion) {
  const container = document.getElementById('userProfileProgression');
  if (!container) return;
  container.hidden = true;
  if (!userId) return;
  try {
    const response = await fetch(`/api/progression/${encodeURIComponent(userId)}`, { headers: getAuthHeaders() });
    if (!response.ok || expectedVersion !== profileLoadVersion) return;
    const xp = await response.json();
    if (expectedVersion !== profileLoadVersion) return;
    container.innerHTML = `
      <div class="progression-heading"><strong>Level ${xp.level} · ${escapeHtml(xp.title)}</strong><span>${formatAnalyticsNumber(xp.lifetimeXP)} XP</span></div>
      <div class="xp-progress" role="progressbar" aria-label="Progress to next level" aria-valuenow="${xp.progressPercent}" aria-valuemin="0" aria-valuemax="100"><span style="width:${Math.max(0, Math.min(100, Number(xp.progressPercent)))}%"></span></div>
      <div class="progression-meta"><span>${formatAnalyticsNumber(xp.xpRemaining)} XP to level ${xp.level + 1}</span></div>
    `;
    container.hidden = false;
  } catch (error) {
    console.warn('Could not load profile progression:', error);
  }
}

function syncEditProfileButtonVisibility() {
  const editButton = document.getElementById('editUserProfileButton');
  if (!editButton) return;

  const localUserId = localStorage.getItem('discordUserID');
  const canEdit = Boolean(localUserId && currentProfileUserId && currentProfileUserId === localUserId);
  editButton.style.display = canEdit ? 'inline-flex' : 'none';
}

function getProfileCountryOptions() {
  if (profileCountryOptionsCache) return profileCountryOptionsCache;

  const countries = [...PROFILE_COUNTRY_OPTIONS];

  try {
    if (typeof Intl?.supportedValuesOf === 'function' && typeof Intl?.DisplayNames === 'function') {
      const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
      const intlCountries = Intl.supportedValuesOf('region')
        .filter((regionCode) => /^[A-Z]{2}$/.test(regionCode))
        .map((regionCode) => regionNames.of(regionCode))
        .filter(Boolean);
      countries.push(...intlCountries);
    }
  } catch (error) {
    console.warn('Using built-in country list for profile options:', error);
  }

  profileCountryOptionsCache = [...new Set(countries)].sort((left, right) => left.localeCompare(right));
  return profileCountryOptionsCache;
}

function closeEditProfileModal() {
  const modal = document.getElementById('editProfileModal');
  if (modal) modal.remove();
}

async function submitProfileUpdate(event) {
  event.preventDefault();

  const token = localStorage.getItem('token');
  if (!token) {
    alert('You must be logged in to update your profile.');
    return;
  }

  const form = event.currentTarget;
  const submitButton = document.getElementById('submitProfileUpdateButton');
  const payload = {
    username: form.querySelector('[name="username"]')?.value || '',
    twitterHandle: form.querySelector('[name="twitterHandle"]')?.value || '',
    aboutMe: form.querySelector('[name="aboutMe"]')?.value || '',
    specialties: form.querySelector('[name="specialties"]')?.value || '',
    location: form.querySelector('[name="location"]')?.value || '',
  };

  if (submitButton) submitButton.disabled = true;

  try {
    const response = await fetch('/api/profile', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const result = await parseResponsePayload(response);

    if (!response.ok) {
      throw new Error(result.message || 'Failed to update profile.');
    }

    const updatedUsername = safeText(result.profile?.username, payload.username).trim();
    const updatedRoutePath = buildUsernameRoutePath(updatedUsername, currentProfileUserId);
    if (result.token) {
      localStorage.setItem('token', result.token);
    }
    localStorage.setItem('username', updatedUsername);
    currentProfileUsername = updatedUsername || currentProfileUsername;
    currentProfileRoutePath = updatedRoutePath;
    const profileTitle = document.getElementById('userProfileTitle');
    if (profileTitle) {
      profileTitle.textContent = `${updatedUsername || 'User'}'s Profile`;
    }
    renderUserProfileDetails(result.profile || payload);
    setSectionHash('userProfileSection', null, updatedRoutePath);
    closeEditProfileModal();
    showConfirmationPopup('✅ Profile updated successfully!');
  } catch (error) {
    console.error('Error updating profile:', error);
    showConfirmationPopup(`❌ ${error.message || 'Failed to update profile.'}`);
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
}

function openEditProfileModal() {
  closeEditProfileModal();

  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';
  modalOverlay.id = 'editProfileModal';

  const modalBox = document.createElement('div');
  modalBox.className = 'modal-box edit-profile-modal-box';

  const profileCountries = getProfileCountryOptions();
  const currentLocation = safeText(currentProfileDetails.location, '').trim();
  const countryOptions = (currentLocation && !profileCountries.includes(currentLocation)
    ? [...profileCountries, currentLocation].sort((left, right) => left.localeCompare(right))
    : profileCountries)
    .map((country) => {
      const selected = country === currentLocation ? 'selected' : '';
      return `<option value="${escapeHtml(country)}" ${selected}>${escapeHtml(country)}</option>`;
    })
    .join('');

  modalBox.innerHTML = `
    <h2>Edit Profile</h2>
    <form id="editProfileForm" class="edit-profile-form">
      <div>
        <label class="edit-profile-label" for="editProfileUsername">Display Name</label>
        <input
          id="editProfileUsername"
          name="username"
          class="edit-profile-control"
          type="text"
          maxlength="32"
          value="${escapeHtml(currentProfileDetails.username)}"
          placeholder="Choose your public Volt name"
        />
      </div>
      <div>
        <label class="edit-profile-label" for="editProfileTwitterHandle">X Username</label>
        <input
          id="editProfileTwitterHandle"
          name="twitterHandle"
          class="edit-profile-control"
          type="text"
          maxlength="15"
          value="${escapeHtml(currentProfileDetails.twitterHandle)}"
          placeholder="your_handle"
        />
      </div>
      <div>
        <label class="edit-profile-label" for="editProfileAboutMe">About Me</label>
        <textarea
          id="editProfileAboutMe"
          name="aboutMe"
          class="edit-profile-control edit-profile-textarea"
          maxlength="500"
          placeholder="Share a short intro..."
        >${escapeHtml(currentProfileDetails.aboutMe)}</textarea>
      </div>
      <div>
        <label class="edit-profile-label" for="editProfileSpecialties">Specialties</label>
        <input
          id="editProfileSpecialties"
          name="specialties"
          class="edit-profile-control"
          type="text"
          maxlength="250"
          value="${escapeHtml(currentProfileDetails.specialties)}"
          placeholder="Builder, artist, trader..."
        />
      </div>
      <div>
        <label class="edit-profile-label" for="editProfileLocation">Country</label>
        <select id="editProfileLocation" name="location" class="edit-profile-control">
          <option value="">Select Country</option>
          ${countryOptions}
        </select>
      </div>
      <div class="modal-buttons">
        <button type="submit" id="submitProfileUpdateButton" class="confirm-button">${buildButtonIconMarkup('fa-solid fa-floppy-disk', 'Save Profile')}</button>
        <button type="button" id="cancelProfileEditButton" class="cancel-button">${buildButtonIconMarkup('fa-solid fa-ban', 'Cancel')}</button>
      </div>
    </form>
  `;

  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  document.getElementById('cancelProfileEditButton')?.addEventListener('click', closeEditProfileModal);
  document.getElementById('editProfileForm')?.addEventListener('submit', submitProfileUpdate);
  modalOverlay.addEventListener('click', (event) => {
    if (event.target === modalOverlay) closeEditProfileModal();
  });
}

function normalizeCountryLookupKey(countryName) {
  return safeText(countryName, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function getCountryMapEntry(countryName, countryLookup = PROFILE_COUNTRY_COORDS) {
  const rawCountryName = safeText(countryName, '').trim();
  if (!rawCountryName) return null;

  if (countryLookup[rawCountryName]) {
    return { countryName: rawCountryName, position: countryLookup[rawCountryName] };
  }

  const lookupKey = normalizeCountryLookupKey(rawCountryName);
  const aliasCountryName = PROFILE_COUNTRY_ALIASES[lookupKey];
  if (aliasCountryName && countryLookup[aliasCountryName]) {
    return { countryName: aliasCountryName, position: countryLookup[aliasCountryName] };
  }

  const matchedCountryName = Object.keys(countryLookup)
    .find((name) => normalizeCountryLookupKey(name) === lookupKey);
  return matchedCountryName
    ? { countryName: matchedCountryName, position: countryLookup[matchedCountryName] }
    : null;
}

function getCountryLatLngLookup() {
  if (profileCountryLatLngCache) return profileCountryLatLngCache;

  profileCountryLatLngCache = { ...PROFILE_COUNTRY_COORDS };
  profileCountryAreaCache = { ...PROFILE_COUNTRY_AREAS };
  return profileCountryLatLngCache;
}

function closeMemberMapCard() {
  document.getElementById('memberMapCard')?.remove();
}

function isMemberMapFullscreenActive() {
  const mapShell = document.getElementById('memberMapShell');
  return Boolean(mapShell?.classList.contains('is-fullscreen-fallback'));
}

function updateMemberMapFullscreenButton() {
  const fullscreenButton = document.getElementById('memberMapFullscreenButton');
  if (!fullscreenButton) return;

  const isExpanded = isMemberMapFullscreenActive();
  fullscreenButton.innerHTML = buildButtonIconMarkup(
    isExpanded ? 'fa-solid fa-compress' : 'fa-solid fa-expand',
    isExpanded ? 'Collapse Map' : 'Expand Map'
  );
  fullscreenButton.setAttribute('aria-label', isExpanded ? 'Collapse map' : 'Expand map');
}

function refreshMemberMapLayout() {
  if (!memberMapInstance) return;
  window.requestAnimationFrame(() => {
    memberMapInstance.invalidateSize();
  });
}

async function exitMemberMapFullscreen() {
  const mapShell = document.getElementById('memberMapShell');
  if (!mapShell) return;

  mapShell.classList.remove('is-fullscreen-fallback');
  updateMemberMapFullscreenButton();
  refreshMemberMapLayout();
}

async function toggleMemberMapFullscreen() {
  const mapShell = document.getElementById('memberMapShell');
  if (!mapShell) return;

  const isExpanded = isMemberMapFullscreenActive();
  if (isExpanded) {
    await exitMemberMapFullscreen();
    return;
  }

  mapShell.classList.add('is-fullscreen-fallback');

  updateMemberMapFullscreenButton();
  refreshMemberMapLayout();
}

function bringMemberMapMarkerToFront(marker) {
  if (!marker || typeof marker.setZIndexOffset !== 'function') return;

  memberMapTopMarkerZIndex += 10000;
  marker.setZIndexOffset(memberMapTopMarkerZIndex);
}

function getMemberMapSpreadScale(countryName) {
  const normalizedCountry = safeText(countryName, '').trim();
  const area = Number(profileCountryAreaCache?.[normalizedCountry]);
  if (!Number.isFinite(area) || area <= 0) return 1.15;

  if (area >= 7000000) return 2.6;
  if (area >= 3000000) return 2.2;
  if (area >= 1000000) return 1.85;
  if (area >= 400000) return 1.55;
  if (area >= 150000) return 1.3;
  if (area >= 50000) return 1.1;
  return 0.95;
}

function getMemberMapMaxSpreadKm(countryName) {
  const normalizedCountry = safeText(countryName, '').trim();
  const area = Number(profileCountryAreaCache?.[normalizedCountry]);
  if (!Number.isFinite(area) || area <= 0) return 180;

  const countryRadiusKm = Math.sqrt(area / Math.PI);
  return Math.max(40, Math.min(420, countryRadiusKm * 0.28));
}

function getMemberMapMarkerPosition(basePosition, countryName, countryIndex, countryCount) {
  if (!basePosition || !memberMapInstance || countryCount <= 1) return basePosition;

  const spreadScale = getMemberMapSpreadScale(countryName);
  const maxSpreadKm = getMemberMapMaxSpreadKm(countryName);
  const maxLatitude = 84;
  const goldenAngle = 2.399963229728653;
  const angle = (-Math.PI / 2) + (countryIndex * goldenAngle);
  const normalizedIndex = countryCount > 1
    ? Math.sqrt((countryIndex + 0.5) / countryCount)
    : 0;
  const radialDistanceKm = maxSpreadKm * normalizedIndex * spreadScale;
  const latitudeRadians = (basePosition.lat * Math.PI) / 180;
  const kmPerLatDegree = 110.574;
  const kmPerLngDegree = Math.max(111.320 * Math.cos(latitudeRadians), 12);
  const latOffset = (Math.sin(angle) * radialDistanceKm) / kmPerLatDegree;
  const lngOffset = (Math.cos(angle) * radialDistanceKm) / kmPerLngDegree;

  return {
    lat: Math.max(-maxLatitude, Math.min(maxLatitude, basePosition.lat + latOffset)),
    lng: L.Util.wrapNum(basePosition.lng + lngOffset, [-180, 180], true),
  };
}

function openMemberMapCard(user) {
  const mapCanvas = document.getElementById('memberMapCanvas');
  if (!mapCanvas || !user) return;

  closeMemberMapCard();

  const card = document.createElement('div');
  card.id = 'memberMapCard';
  card.className = 'member-map-card';
  card.innerHTML = `
    <div class="member-map-card-header">
      <img class="member-map-card-avatar" alt="Discord avatar" />
      <div>
        <h3 class="member-map-card-name">${escapeHtml(user.username || user.userID || 'User')}</h3>
        <div class="member-map-card-location">${escapeHtml(user.location || 'Unknown')}</div>
      </div>
    </div>
    <div class="member-map-card-actions">
      <button type="button" id="memberMapViewProfileButton" class="btn text-sm font-bold">${buildButtonIconMarkup('fa-solid fa-address-card', 'View Profile')}</button>
      ${canMessageMember(user.userID) ? `<button type="button" id="memberMapMessageButton" class="btn text-sm font-bold">${buildButtonIconMarkup('fa-solid fa-envelope', 'Message')}</button>` : ''}
      <button type="button" id="memberMapCloseCardButton" class="btn text-sm font-bold">${buildButtonIconMarkup('fa-solid fa-xmark', 'Close')}</button>
    </div>
  `;

  mapCanvas.appendChild(card);
  hydrateUserAvatar(user.userID, card.querySelector('.member-map-card-avatar'));

  document.getElementById('memberMapCloseCardButton')?.addEventListener('click', closeMemberMapCard);
  document.getElementById('memberMapMessageButton')?.addEventListener('click', () => {
    closeMemberMapCard();
    openChatView(user);
  });
  document.getElementById('memberMapViewProfileButton')?.addEventListener('click', () => {
    closeMemberMapCard();
    if (typeof showSection === 'function') {
      showSection('userProfileSection', {
        profileUserId: user.userID,
        profileRoutePath: user.username
          ? `username/${encodeURIComponent(user.username)}`
          : encodeURIComponent(user.userID),
      });
    }
    fetchUserHoldingsFor(user.userID);
    fetchVoltBalance();
    fetchQuestStatus();
  });
}

async function renderMemberMap(users) {
  const mapCanvas = document.getElementById('memberMapCanvas');
  const mapStatus = document.getElementById('memberMapStatus');
  if (!mapCanvas) return;

  if (typeof L === 'undefined') {
    if (mapStatus) {
      mapStatus.textContent = 'Interactive map library failed to load.';
    }
    return;
  }

  if (!memberMapInstance) {
    memberMapInstance = L.map('memberMapCanvas', {
      worldCopyJump: true,
      minZoom: 1,
      maxZoom: 8,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      zoomControl: true,
      maxBounds: [[-85, -180], [85, 180]],
      maxBoundsViscosity: 0.35,
    }).fitBounds([[-58, -180], [85, 180]], {
      padding: [24, 24],
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(memberMapInstance);

    memberMapMarkersLayer = L.layerGroup().addTo(memberMapInstance);
    memberMapInstance.on('click', closeMemberMapCard);
    memberMapInstance.on('zoomend', () => {
      if (currentMapUsers.length) {
        renderMemberMap(currentMapUsers);
      }
    });
  }

  if (!memberMapFullscreenListenersBound) {
    document.getElementById('memberMapFullscreenButton')?.addEventListener('click', toggleMemberMapFullscreen);
    window.addEventListener('resize', refreshMemberMapLayout);
    memberMapFullscreenListenersBound = true;
  }

  memberMapInstance.invalidateSize();
  memberMapMarkersLayer.clearLayers();
  closeMemberMapCard();
  updateMemberMapFullscreenButton();

  const countryLookup = await getCountryLatLngLookup();
  const usersByCountry = new Map();

  (users || []).forEach((user) => {
    const countryEntry = getCountryMapEntry(user.location, countryLookup);
    if (!countryEntry) return;
    const { countryName, position } = countryEntry;

    if (!usersByCountry.has(countryName)) {
      usersByCountry.set(countryName, []);
    }
    usersByCountry.get(countryName).push({ user, position });
  });

  let renderedCount = 0;
  usersByCountry.forEach((countryUsers, countryName) => {
    countryUsers.forEach(({ user, position }, countryIndex) => {
      const markerPosition = getMemberMapMarkerPosition(position, countryName, countryIndex, countryUsers.length);
      const marker = L.marker(
        [markerPosition.lat, markerPosition.lng],
        {
          icon: L.divIcon({
            className: 'member-map-pin',
            iconSize: [38, 54],
            iconAnchor: [19, 54],
            html: `
              <img class="member-map-pin-avatar" alt="${escapeHtml(user.username || 'User')}" />
              <span class="member-map-pin-stem"></span>
            `,
          }),
        }
      );
      marker.on('mouseover', () => bringMemberMapMarkerToFront(marker));
      marker.on('focus', () => bringMemberMapMarkerToFront(marker));
      marker.on('click', () => openMemberMapCard(user));
      marker.addTo(memberMapMarkersLayer);
      const pinEl = marker.getElement();
      if (pinEl) {
        hydrateUserAvatar(user.userID, pinEl.querySelector('.member-map-pin-avatar'));
      } else {
        marker.once('add', () => {
          hydrateUserAvatar(user.userID, marker.getElement()?.querySelector('.member-map-pin-avatar'));
        });
      }
      renderedCount += 1;
    });
  });

  if (mapStatus) {
    mapStatus.textContent = renderedCount
      ? `Showing ${renderedCount} mapped member${renderedCount === 1 ? '' : 's'}.`
      : 'No members have added a supported country yet.';
  }
}

async function loadMemberMap() {
  const mapStatus = document.getElementById('memberMapStatus');
  if (mapStatus) mapStatus.textContent = 'Loading map pins...';

  updateMemberMapFullscreenButton();

  try {
    const response = await fetch('/api/profile-map', {
      headers: getAuthHeaders(),
    });
    const users = await parseResponsePayload(response);
    if (!response.ok) {
      throw new Error(users.message || 'Failed to load map users.');
    }
    currentMapUsers = Array.isArray(users) ? users : [];
    await renderMemberMap(currentMapUsers);
  } catch (error) {
    console.error('Error loading member map:', error);
    if (mapStatus) {
      mapStatus.textContent = 'Could not load member map.';
    }
  }
}

async function fetchDiscordUserMeta(userId) {
  if (!userId) return null;
  try {
    const res = await fetch(`/api/discord-user/${userId}`, {
      headers: getAuthHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch Discord user meta: ${res.statusText}`);
    }
    return await res.json();
  } catch (error) {
    console.error('Error fetching Discord user meta:', error);
    return null;
  }
}

function applyAvatarImage(imgEl, url) {
  if (!imgEl) return;
  if (url) {
    imgEl.src = url;
    imgEl.style.display = 'block';
  } else {
    imgEl.removeAttribute('src');
    imgEl.style.display = 'none';
  }
}

async function hydrateUserAvatar(userId, imgEl, tagEl) {
  if (!userId) {
    applyAvatarImage(imgEl, null);
    if (tagEl) tagEl.textContent = '';
    return;
  }
  const meta = await fetchDiscordUserMeta(userId);
  applyAvatarImage(imgEl, meta?.avatarUrl || null);
  if (tagEl) {
    tagEl.textContent = meta?.tag ? `@${meta.tag}` : '';
  }
}

let currentUserTokens = [];
let currentProfileUserId = null;
let currentProfileUsername = null;
let currentProfileRoutePath = null;
let profileLoadVersion = 0;
const messageProfileButton = document.getElementById('messageProfileButton');
const rpsProfileButton = document.getElementById('rpsProfileButton');
messageProfileButton?.addEventListener('click', () => {
  if (!messageProfileButton.hidden) {
    openChatView({ userID: currentProfileUserId, username: currentProfileUsername });
  }
});
rpsProfileButton?.addEventListener('click', () => {
  if (!rpsProfileButton.hidden) {
    openRpsChallengeDialog({ userID: currentProfileUserId, username: currentProfileUsername });
  }
});
let currentInventoryRoutePath = null;
let solarianMosaicImageObserver = null;
const solarianImageLoadCache = new Map();
const solarianImagePreloadQueue = [];
const solarianImagePreloadQueuedUrls = new Set();
const SOLARIAN_IMAGE_PRELOAD_CONCURRENCY = 4;
let solarianImagePreloadActiveCount = 0;
let currentSolarianMosaicTokens = [];
let currentSolarianMosaicRenderedCount = 0;
const solarianMosaicLoadQueue = [];
let solarianMosaicActiveLoadCount = 0;
let currentProfileDetails = {
  username: '',
  aboutMe: '',
  specialties: '',
  location: '',
  twitterHandle: '',
  wallets: [],
  walletAddress: '',
};
let profileCountryOptionsCache = null;
let currentMapUsers = [];
let memberMapInstance = null;
let memberMapMarkersLayer = null;
let memberMapTopMarkerZIndex = 0;
let memberMapFullscreenListenersBound = false;
let profileCountryLatLngCache = null;
let profileCountryAreaCache = null;
const PROFILE_COUNTRY_OPTIONS = [
  'Afghanistan',
  'Albania',
  'Algeria',
  'American Samoa',
  'Andorra',
  'Angola',
  'Anguilla',
  'Antarctica',
  'Antigua and Barbuda',
  'Argentina',
  'Armenia',
  'Aruba',
  'Australia',
  'Austria',
  'Azerbaijan',
  'Bahamas',
  'Bahrain',
  'Bangladesh',
  'Barbados',
  'Belarus',
  'Belgium',
  'Belize',
  'Benin',
  'Bermuda',
  'Bhutan',
  'Bolivia',
  'Bosnia and Herzegovina',
  'Botswana',
  'Bouvet Island',
  'Brazil',
  'British Indian Ocean Territory',
  'Brunei',
  'Bulgaria',
  'Burkina Faso',
  'Burundi',
  'Cambodia',
  'Cameroon',
  'Canada',
  'Cape Verde',
  'Caribbean Netherlands',
  'Cayman Islands',
  'Central African Republic',
  'Chad',
  'Chile',
  'China',
  'Christmas Island',
  'Cocos (Keeling) Islands',
  'Colombia',
  'Comoros',
  'Congo',
  'Cook Islands',
  'Costa Rica',
  "Cote d'Ivoire",
  'Croatia',
  'Cuba',
  'Curacao',
  'Cyprus',
  'Czechia',
  'Democratic Republic of the Congo',
  'Denmark',
  'Djibouti',
  'Dominica',
  'Dominican Republic',
  'Ecuador',
  'Egypt',
  'El Salvador',
  'Equatorial Guinea',
  'Eritrea',
  'Estonia',
  'Eswatini',
  'Ethiopia',
  'Falkland Islands',
  'Faroe Islands',
  'Fiji',
  'Finland',
  'France',
  'French Guiana',
  'French Polynesia',
  'French Southern Territories',
  'Gabon',
  'Gambia',
  'Georgia',
  'Germany',
  'Ghana',
  'Gibraltar',
  'Greece',
  'Greenland',
  'Grenada',
  'Guadeloupe',
  'Guam',
  'Guatemala',
  'Guernsey',
  'Guinea',
  'Guinea-Bissau',
  'Guyana',
  'Haiti',
  'Heard Island and McDonald Islands',
  'Honduras',
  'Hong Kong',
  'Hungary',
  'Iceland',
  'India',
  'Indonesia',
  'Iran',
  'Iraq',
  'Ireland',
  'Isle of Man',
  'Israel',
  'Italy',
  'Jamaica',
  'Japan',
  'Jersey',
  'Jordan',
  'Kazakhstan',
  'Kenya',
  'Kiribati',
  'Kosovo',
  'Kuwait',
  'Kyrgyzstan',
  'Laos',
  'Latvia',
  'Lebanon',
  'Lesotho',
  'Liberia',
  'Libya',
  'Liechtenstein',
  'Lithuania',
  'Luxembourg',
  'Macao',
  'Madagascar',
  'Malawi',
  'Malaysia',
  'Maldives',
  'Mali',
  'Malta',
  'Marshall Islands',
  'Martinique',
  'Mauritania',
  'Mauritius',
  'Mayotte',
  'Mexico',
  'Micronesia',
  'Moldova',
  'Monaco',
  'Mongolia',
  'Montenegro',
  'Montserrat',
  'Morocco',
  'Mozambique',
  'Myanmar',
  'Namibia',
  'Nauru',
  'Nepal',
  'Netherlands',
  'New Caledonia',
  'New Zealand',
  'Nicaragua',
  'Niger',
  'Nigeria',
  'Niue',
  'Norfolk Island',
  'North Korea',
  'North Macedonia',
  'Northern Mariana Islands',
  'Norway',
  'Oman',
  'Pakistan',
  'Palau',
  'Palestine',
  'Panama',
  'Papua New Guinea',
  'Paraguay',
  'Peru',
  'Philippines',
  'Pitcairn Islands',
  'Poland',
  'Portugal',
  'Puerto Rico',
  'Qatar',
  'Reunion',
  'Romania',
  'Russia',
  'Rwanda',
  'Saint Barthelemy',
  'Saint Helena, Ascension and Tristan da Cunha',
  'Saint Kitts and Nevis',
  'Saint Lucia',
  'Saint Martin',
  'Saint Pierre and Miquelon',
  'Saint Vincent and the Grenadines',
  'Samoa',
  'San Marino',
  'Sao Tome and Principe',
  'Saudi Arabia',
  'Senegal',
  'Serbia',
  'Seychelles',
  'Sierra Leone',
  'Singapore',
  'Sint Maarten',
  'Slovakia',
  'Slovenia',
  'Solomon Islands',
  'Somalia',
  'South Africa',
  'South Georgia and the South Sandwich Islands',
  'South Korea',
  'South Sudan',
  'Spain',
  'Sri Lanka',
  'Sudan',
  'Suriname',
  'Svalbard and Jan Mayen',
  'Sweden',
  'Switzerland',
  'Syria',
  'Taiwan',
  'Tajikistan',
  'Tanzania',
  'Thailand',
  'Timor-Leste',
  'Togo',
  'Tokelau',
  'Tonga',
  'Trinidad and Tobago',
  'Tunisia',
  'Turkey',
  'Turkmenistan',
  'Turks and Caicos Islands',
  'Tuvalu',
  'Uganda',
  'Ukraine',
  'United Arab Emirates',
  'United Kingdom',
  'United States',
  'United States Minor Outlying Islands',
  'Uruguay',
  'Uzbekistan',
  'Vanuatu',
  'Vatican City',
  'Venezuela',
  'Vietnam',
  'Virgin Islands, British',
  'Virgin Islands, U.S.',
  'Wallis and Futuna',
  'Western Sahara',
  'Yemen',
  'Zambia',
  'Zimbabwe',
  'Aland Islands',
];

// Keep map rendering self-contained: the legacy public REST Countries endpoint is retired,
// while its replacement requires credentials that must not be exposed in browser code.
const PROFILE_COUNTRY_COORDS = {
  'Afghanistan': { lat: 33, lng: 65 },
  'Albania': { lat: 41, lng: 20 },
  'Algeria': { lat: 28, lng: 3 },
  'American Samoa': { lat: -14.3333, lng: -170 },
  'Andorra': { lat: 42.5, lng: 1.5 },
  'Angola': { lat: -12.5, lng: 18.5 },
  'Anguilla': { lat: 18.25, lng: -63.1667 },
  'Antarctica': { lat: -74.65, lng: 4.48 },
  'Antigua and Barbuda': { lat: 17.05, lng: -61.8 },
  'Argentina': { lat: -34, lng: -64 },
  'Armenia': { lat: 40, lng: 45 },
  'Aruba': { lat: 12.5, lng: -69.9667 },
  'Australia': { lat: -27, lng: 133 },
  'Austria': { lat: 47.3333, lng: 13.3333 },
  'Azerbaijan': { lat: 40.5, lng: 47.5 },
  'Bahamas': { lat: 24.25, lng: -76 },
  'Bahrain': { lat: 26, lng: 50.55 },
  'Bangladesh': { lat: 24, lng: 90 },
  'Barbados': { lat: 13.1667, lng: -59.5333 },
  'Belarus': { lat: 53, lng: 28 },
  'Belgium': { lat: 50.8333, lng: 4 },
  'Belize': { lat: 17.25, lng: -88.75 },
  'Benin': { lat: 9.5, lng: 2.25 },
  'Bermuda': { lat: 32.3333, lng: -64.75 },
  'Bhutan': { lat: 27.5, lng: 90.5 },
  'Bolivia': { lat: -17, lng: -65 },
  'Bosnia and Herzegovina': { lat: 44, lng: 18 },
  'Botswana': { lat: -22, lng: 24 },
  'Bouvet Island': { lat: -54.4333, lng: 3.4 },
  'Brazil': { lat: -10, lng: -55 },
  'British Indian Ocean Territory': { lat: -6, lng: 71.5 },
  'Brunei': { lat: 4.5, lng: 114.6667 },
  'Bulgaria': { lat: 43, lng: 25 },
  'Burkina Faso': { lat: 13, lng: -2 },
  'Burundi': { lat: -3.5, lng: 30 },
  'Cambodia': { lat: 13, lng: 105 },
  'Cameroon': { lat: 6, lng: 12 },
  'Canada': { lat: 60, lng: -95 },
  'Cape Verde': { lat: 16, lng: -24 },
  'Caribbean Netherlands': { lat: 12.15, lng: -68.2667 },
  'Cayman Islands': { lat: 19.5, lng: -80.5 },
  'Central African Republic': { lat: 7, lng: 21 },
  'Chad': { lat: 15, lng: 19 },
  'Chile': { lat: -30, lng: -71 },
  'China': { lat: 35, lng: 105 },
  'Christmas Island': { lat: -10.5, lng: 105.6667 },
  'Cocos (Keeling) Islands': { lat: -12.5, lng: 96.8333 },
  'Colombia': { lat: 4, lng: -72 },
  'Comoros': { lat: -12.1667, lng: 44.25 },
  'Congo': { lat: -1, lng: 15 },
  'Cook Islands': { lat: -21.2333, lng: -159.7667 },
  'Costa Rica': { lat: 10, lng: -84 },
  'Cote d\'Ivoire': { lat: 8, lng: -5 },
  'Croatia': { lat: 45.1667, lng: 15.5 },
  'Cuba': { lat: 21.5, lng: -80 },
  'Curacao': { lat: 12.1167, lng: -68.9333 },
  'Cyprus': { lat: 35, lng: 33 },
  'Czechia': { lat: 49.75, lng: 15.5 },
  'Democratic Republic of the Congo': { lat: 0, lng: 25 },
  'Denmark': { lat: 56, lng: 10 },
  'Djibouti': { lat: 11.5, lng: 43 },
  'Dominica': { lat: 15.4167, lng: -61.3333 },
  'Dominican Republic': { lat: 19, lng: -70.6667 },
  'Ecuador': { lat: -2, lng: -77.5 },
  'Egypt': { lat: 27, lng: 30 },
  'El Salvador': { lat: 13.8333, lng: -88.9167 },
  'Equatorial Guinea': { lat: 2, lng: 10 },
  'Eritrea': { lat: 15, lng: 39 },
  'Estonia': { lat: 59, lng: 26 },
  'Eswatini': { lat: -26.5, lng: 31.5 },
  'Ethiopia': { lat: 8, lng: 38 },
  'Falkland Islands': { lat: -51.75, lng: -59 },
  'Faroe Islands': { lat: 62, lng: -7 },
  'Fiji': { lat: -18, lng: 175 },
  'Finland': { lat: 64, lng: 26 },
  'France': { lat: 46, lng: 2 },
  'French Guiana': { lat: 4, lng: -53 },
  'French Polynesia': { lat: -15, lng: -140 },
  'French Southern Territories': { lat: -49.25, lng: 69.167 },
  'Gabon': { lat: -1, lng: 11.75 },
  'Gambia': { lat: 13.4667, lng: -16.5667 },
  'Georgia': { lat: 42, lng: 43.5 },
  'Germany': { lat: 51, lng: 9 },
  'Ghana': { lat: 8, lng: -2 },
  'Gibraltar': { lat: 36.1333, lng: -5.35 },
  'Greece': { lat: 39, lng: 22 },
  'Greenland': { lat: 72, lng: -40 },
  'Grenada': { lat: 12.1167, lng: -61.6667 },
  'Guadeloupe': { lat: 16.25, lng: -61.5833 },
  'Guam': { lat: 13.4667, lng: 144.7833 },
  'Guatemala': { lat: 15.5, lng: -90.25 },
  'Guernsey': { lat: 49.4667, lng: -2.5833 },
  'Guinea': { lat: 11, lng: -10 },
  'Guinea-Bissau': { lat: 12, lng: -15 },
  'Guyana': { lat: 5, lng: -59 },
  'Haiti': { lat: 19, lng: -72.4167 },
  'Heard Island and McDonald Islands': { lat: -53.1, lng: 72.5167 },
  'Honduras': { lat: 15, lng: -86.5 },
  'Hong Kong': { lat: 22.25, lng: 114.1667 },
  'Hungary': { lat: 47, lng: 20 },
  'Iceland': { lat: 65, lng: -18 },
  'India': { lat: 20, lng: 77 },
  'Indonesia': { lat: -5, lng: 120 },
  'Iran': { lat: 32, lng: 53 },
  'Iraq': { lat: 33, lng: 44 },
  'Ireland': { lat: 53, lng: -8 },
  'Isle of Man': { lat: 54.25, lng: -4.5 },
  'Israel': { lat: 31.5, lng: 34.75 },
  'Italy': { lat: 42.8333, lng: 12.8333 },
  'Jamaica': { lat: 18.25, lng: -77.5 },
  'Japan': { lat: 36, lng: 138 },
  'Jersey': { lat: 49.25, lng: -2.1667 },
  'Jordan': { lat: 31, lng: 36 },
  'Kazakhstan': { lat: 48, lng: 68 },
  'Kenya': { lat: 1, lng: 38 },
  'Kiribati': { lat: 1.4167, lng: 173 },
  'Kosovo': { lat: 42.6667, lng: 21.1667 },
  'Kuwait': { lat: 29.5, lng: 45.75 },
  'Kyrgyzstan': { lat: 41, lng: 75 },
  'Laos': { lat: 18, lng: 105 },
  'Latvia': { lat: 57, lng: 25 },
  'Lebanon': { lat: 33.8333, lng: 35.8333 },
  'Lesotho': { lat: -29.5, lng: 28.5 },
  'Liberia': { lat: 6.5, lng: -9.5 },
  'Libya': { lat: 25, lng: 17 },
  'Liechtenstein': { lat: 47.2667, lng: 9.5333 },
  'Lithuania': { lat: 56, lng: 24 },
  'Luxembourg': { lat: 49.75, lng: 6.1667 },
  'Macao': { lat: 22.1667, lng: 113.55 },
  'Madagascar': { lat: -20, lng: 47 },
  'Malawi': { lat: -13.5, lng: 34 },
  'Malaysia': { lat: 2.5, lng: 112.5 },
  'Maldives': { lat: 3.25, lng: 73 },
  'Mali': { lat: 17, lng: -4 },
  'Malta': { lat: 35.8333, lng: 14.5833 },
  'Marshall Islands': { lat: 9, lng: 168 },
  'Martinique': { lat: 14.6667, lng: -61 },
  'Mauritania': { lat: 20, lng: -12 },
  'Mauritius': { lat: -20.2833, lng: 57.55 },
  'Mayotte': { lat: -12.8333, lng: 45.1667 },
  'Mexico': { lat: 23, lng: -102 },
  'Micronesia': { lat: 6.9167, lng: 158.25 },
  'Moldova': { lat: 47, lng: 29 },
  'Monaco': { lat: 43.7333, lng: 7.4 },
  'Mongolia': { lat: 46, lng: 105 },
  'Montenegro': { lat: 42.5, lng: 19.3 },
  'Montserrat': { lat: 16.75, lng: -62.2 },
  'Morocco': { lat: 32, lng: -5 },
  'Mozambique': { lat: -18.25, lng: 35 },
  'Myanmar': { lat: 22, lng: 98 },
  'Namibia': { lat: -22, lng: 17 },
  'Nauru': { lat: -0.5333, lng: 166.9167 },
  'Nepal': { lat: 28, lng: 84 },
  'Netherlands': { lat: 52.5, lng: 5.75 },
  'New Caledonia': { lat: -21.5, lng: 165.5 },
  'New Zealand': { lat: -41, lng: 174 },
  'Nicaragua': { lat: 13, lng: -85 },
  'Niger': { lat: 16, lng: 8 },
  'Nigeria': { lat: 10, lng: 8 },
  'Niue': { lat: -19.0333, lng: -169.8667 },
  'Norfolk Island': { lat: -29.0333, lng: 167.95 },
  'North Korea': { lat: 40, lng: 127 },
  'North Macedonia': { lat: 41.8333, lng: 22 },
  'Northern Mariana Islands': { lat: 15.2, lng: 145.75 },
  'Norway': { lat: 62, lng: 10 },
  'Oman': { lat: 21, lng: 57 },
  'Pakistan': { lat: 30, lng: 70 },
  'Palau': { lat: 7.5, lng: 134.5 },
  'Palestine': { lat: 31.9, lng: 35.2 },
  'Panama': { lat: 9, lng: -80 },
  'Papua New Guinea': { lat: -6, lng: 147 },
  'Paraguay': { lat: -23, lng: -58 },
  'Peru': { lat: -10, lng: -76 },
  'Philippines': { lat: 13, lng: 122 },
  'Pitcairn Islands': { lat: -25.0667, lng: -130.1 },
  'Poland': { lat: 52, lng: 20 },
  'Portugal': { lat: 39.5, lng: -8 },
  'Puerto Rico': { lat: 18.25, lng: -66.5 },
  'Qatar': { lat: 25.5, lng: 51.25 },
  'Reunion': { lat: -21.15, lng: 55.5 },
  'Romania': { lat: 46, lng: 25 },
  'Russia': { lat: 60, lng: 100 },
  'Rwanda': { lat: -2, lng: 30 },
  'Saint Barthelemy': { lat: 18.5, lng: -63.4167 },
  'Saint Helena, Ascension and Tristan da Cunha': { lat: -15.95, lng: -5.7 },
  'Saint Kitts and Nevis': { lat: 17.3333, lng: -62.75 },
  'Saint Lucia': { lat: 13.8833, lng: -60.9667 },
  'Saint Martin': { lat: 18.0833, lng: -63.95 },
  'Saint Pierre and Miquelon': { lat: 46.8333, lng: -56.3333 },
  'Saint Vincent and the Grenadines': { lat: 13.25, lng: -61.2 },
  'Samoa': { lat: -13.5833, lng: -172.3333 },
  'San Marino': { lat: 43.7667, lng: 12.4167 },
  'Sao Tome and Principe': { lat: 1, lng: 7 },
  'Saudi Arabia': { lat: 25, lng: 45 },
  'Senegal': { lat: 14, lng: -14 },
  'Serbia': { lat: 44, lng: 21 },
  'Seychelles': { lat: -4.5833, lng: 55.6667 },
  'Sierra Leone': { lat: 8.5, lng: -11.5 },
  'Singapore': { lat: 1.3667, lng: 103.8 },
  'Sint Maarten': { lat: 18.0333, lng: -63.05 },
  'Slovakia': { lat: 48.6667, lng: 19.5 },
  'Slovenia': { lat: 46.1167, lng: 14.8167 },
  'Solomon Islands': { lat: -8, lng: 159 },
  'Somalia': { lat: 10, lng: 49 },
  'South Africa': { lat: -29, lng: 24 },
  'South Georgia and the South Sandwich Islands': { lat: -54.5, lng: -37 },
  'South Korea': { lat: 37, lng: 127.5 },
  'South Sudan': { lat: 7, lng: 30 },
  'Spain': { lat: 40, lng: -4 },
  'Sri Lanka': { lat: 7, lng: 81 },
  'Sudan': { lat: 15, lng: 30 },
  'Suriname': { lat: 4, lng: -56 },
  'Svalbard and Jan Mayen': { lat: 78, lng: 20 },
  'Sweden': { lat: 62, lng: 15 },
  'Switzerland': { lat: 47, lng: 8 },
  'Syria': { lat: 35, lng: 38 },
  'Taiwan': { lat: 23.5, lng: 121 },
  'Tajikistan': { lat: 39, lng: 71 },
  'Tanzania': { lat: -6, lng: 35 },
  'Thailand': { lat: 15, lng: 100 },
  'Timor-Leste': { lat: -8.8333, lng: 125.9167 },
  'Togo': { lat: 8, lng: 1.1667 },
  'Tokelau': { lat: -9, lng: -172 },
  'Tonga': { lat: -20, lng: -175 },
  'Trinidad and Tobago': { lat: 11, lng: -61 },
  'Tunisia': { lat: 34, lng: 9 },
  'Turkey': { lat: 39, lng: 35 },
  'Turkmenistan': { lat: 40, lng: 60 },
  'Turks and Caicos Islands': { lat: 21.75, lng: -71.5833 },
  'Tuvalu': { lat: -8, lng: 178 },
  'Uganda': { lat: 1, lng: 32 },
  'Ukraine': { lat: 49, lng: 32 },
  'United Arab Emirates': { lat: 24, lng: 54 },
  'United Kingdom': { lat: 54, lng: -2 },
  'United States': { lat: 38, lng: -97 },
  'United States Minor Outlying Islands': { lat: 19.2823, lng: 166.647 },
  'Uruguay': { lat: -33, lng: -56 },
  'Uzbekistan': { lat: 41, lng: 64 },
  'Vanuatu': { lat: -16, lng: 167 },
  'Vatican City': { lat: 41.9, lng: 12.45 },
  'Venezuela': { lat: 8, lng: -66 },
  'Vietnam': { lat: 16.1667, lng: 107.8333 },
  'Virgin Islands, British': { lat: 18.4314, lng: -64.6231 },
  'Virgin Islands, U.S.': { lat: 18.34, lng: -64.93 },
  'Wallis and Futuna': { lat: -13.3, lng: -176.2 },
  'Western Sahara': { lat: 24.5, lng: -13 },
  'Yemen': { lat: 15, lng: 48 },
  'Zambia': { lat: -15, lng: 30 },
  'Zimbabwe': { lat: -20, lng: 30 },
  'Aland Islands': { lat: 60.1167, lng: 19.9 },
};

const PROFILE_COUNTRY_ALIASES = {
  'burma': 'Myanmar',
  'czech republic': 'Czechia',
  'east timor': 'Timor-Leste',
  'ivory coast': "Cote d'Ivoire",
  'korea north': 'North Korea',
  'korea south': 'South Korea',
  'macau': 'Macao',
  'palestine state of': 'Palestine',
  'republic of korea': 'South Korea',
  'russian federation': 'Russia',
  'state of palestine': 'Palestine',
  'swaziland': 'Eswatini',
  'turkiye': 'Turkey',
  'uae': 'United Arab Emirates',
  'uk': 'United Kingdom',
  'united states of america': 'United States',
  'us': 'United States',
  'usa': 'United States',
};

const PROFILE_COUNTRY_AREAS = {
  'United States': 9833517,
  Canada: 9984670,
  Mexico: 1964375,
  Brazil: 8515767,
  Argentina: 2780400,
  'United Kingdom': 242900,
  Ireland: 70273,
  France: 551695,
  Spain: 505992,
  Portugal: 92212,
  Germany: 357114,
  Netherlands: 41850,
  Italy: 301340,
  Sweden: 450295,
  Norway: 385207,
  Poland: 312696,
  Ukraine: 603500,
  Turkey: 783562,
  Egypt: 1002450,
  Nigeria: 923768,
  'South Africa': 1221037,
  Pakistan: 881913,
  India: 3287263,
  China: 9596961,
  Japan: 377975,
  'South Korea': 100210,
  Philippines: 300000,
  Indonesia: 1904569,
  Singapore: 734,
  Thailand: 513120,
  Vietnam: 331212,
  Australia: 7692024,
  'New Zealand': 268838,
};

function applySolarianImageSource(imgEl, imageUrl, loadingClassName = null) {
  if (!imgEl || !imageUrl) return;

  const markLoaded = () => {
    solarianImageLoadCache.set(imageUrl, true);
    if (loadingClassName) {
      imgEl.classList.remove(loadingClassName, 'is-error');
    }
  };

  if (solarianImageLoadCache.get(imageUrl)) {
    imgEl.src = imageUrl;
    markLoaded();
    return;
  }

  if (loadingClassName) {
    imgEl.classList.add(loadingClassName);
  }

  imgEl.addEventListener('load', markLoaded, { once: true });
  imgEl.addEventListener('error', () => {
    if (loadingClassName) {
      imgEl.classList.remove(loadingClassName);
      imgEl.classList.add('is-error');
    }
  }, { once: true });
  imgEl.src = imageUrl;
}

function pumpSolarianImagePreloadQueue() {
  while (
    solarianImagePreloadActiveCount < SOLARIAN_IMAGE_PRELOAD_CONCURRENCY &&
    solarianImagePreloadQueue.length
  ) {
    const imageUrl = solarianImagePreloadQueue.shift();
    if (!imageUrl || solarianImageLoadCache.get(imageUrl)) {
      solarianImagePreloadQueuedUrls.delete(imageUrl);
      continue;
    }

    solarianImagePreloadActiveCount += 1;
    const preloadImage = new Image();

    const finishPreload = () => {
      solarianImagePreloadActiveCount = Math.max(0, solarianImagePreloadActiveCount - 1);
      solarianImagePreloadQueuedUrls.delete(imageUrl);
      pumpSolarianImagePreloadQueue();
    };

    preloadImage.addEventListener('load', () => {
      solarianImageLoadCache.set(imageUrl, true);
      finishPreload();
    }, { once: true });
    preloadImage.addEventListener('error', finishPreload, { once: true });
    preloadImage.src = imageUrl;
  }
}

function queueSolarianImagePreloads(tokens) {
  if (!Array.isArray(tokens) || !tokens.length) return;

  const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1024;
  const isSmallScreen = viewportWidth <= 700;
  if (isSmallScreen && tokens.length > 20) {
    return;
  }

  tokens.forEach((token) => {
    const imageUrl = token?.metadata?.image;
    if (
      !imageUrl ||
      solarianImageLoadCache.get(imageUrl) ||
      solarianImagePreloadQueuedUrls.has(imageUrl)
    ) {
      return;
    }

    solarianImagePreloadQueuedUrls.add(imageUrl);
    solarianImagePreloadQueue.push(imageUrl);
  });

  pumpSolarianImagePreloadQueue();
}

function getSolarianMosaicBatchSize(totalCount = 0) {
  if (totalCount <= 20) return totalCount;

  const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1024;
  const isSmallScreen = viewportWidth <= 700;
  return isSmallScreen ? 12 : 30;
}

function getSolarianMosaicLoadConcurrency() {
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 1024;
  return viewportWidth <= 700 ? 2 : 6;
}

function pumpSolarianMosaicLoadQueue() {
  const maxConcurrentLoads = getSolarianMosaicLoadConcurrency();

  while (solarianMosaicActiveLoadCount < maxConcurrentLoads && solarianMosaicLoadQueue.length) {
    const img = solarianMosaicLoadQueue.shift();
    const sourceUrl = img?.dataset?.src;
    if (!img || !sourceUrl || img.dataset.loaded === '1') {
      continue;
    }

    img.dataset.loaded = '1';
    solarianMosaicActiveLoadCount += 1;

    const finishLoad = () => {
      solarianMosaicActiveLoadCount = Math.max(0, solarianMosaicActiveLoadCount - 1);
      pumpSolarianMosaicLoadQueue();
    };

    if (solarianImageLoadCache.get(sourceUrl)) {
      img.src = sourceUrl;
      img.classList.remove('is-loading', 'is-error');
      finishLoad();
      continue;
    }

    img.classList.add('is-loading');
    const preloadImage = new Image();
    preloadImage.addEventListener('load', () => {
      solarianImageLoadCache.set(sourceUrl, true);
      img.src = sourceUrl;
      img.classList.remove('is-loading', 'is-error');
      finishLoad();
    }, { once: true });
    preloadImage.addEventListener('error', () => {
      img.classList.remove('is-loading');
      img.classList.add('is-error');
      finishLoad();
    }, { once: true });
    preloadImage.decoding = 'async';
    preloadImage.src = sourceUrl;
  }
}

function maybeAppendSolarianMosaicBatch(mosaicGrid, force = false) {
  if (!mosaicGrid) return;

  const totalCount = currentSolarianMosaicTokens.length;
  if (!totalCount || currentSolarianMosaicRenderedCount >= totalCount) return;

  const remaining = totalCount - currentSolarianMosaicRenderedCount;
  const batchSize = getSolarianMosaicBatchSize(totalCount);
  const shouldAppend =
    force ||
    currentSolarianMosaicRenderedCount === 0 ||
    (mosaicGrid.scrollTop + mosaicGrid.clientHeight >= mosaicGrid.scrollHeight - 320);

  if (!shouldAppend) return;

  const fragment = document.createDocumentFragment();
  const nextTokens = currentSolarianMosaicTokens.slice(
    currentSolarianMosaicRenderedCount,
    currentSolarianMosaicRenderedCount + Math.min(batchSize, remaining)
  );

  const loadMosaicImage = (img) => {
    const sourceUrl = img.dataset.src;
    if (!sourceUrl || img.dataset.loaded === '1') return;
    img.dataset.loaded = '1';
    applySolarianImageSource(img, sourceUrl, 'is-loading');
  };

  nextTokens.forEach((token) => {
    if (!token?.metadata?.image) return;
    const img = document.createElement('img');
    img.dataset.src = token.metadata.image;
    img.alt = 'Solarian';
    img.className = 'solarian-mosaic-image';

    fragment.appendChild(img);
    solarianMosaicLoadQueue.push(img);
  });

  currentSolarianMosaicRenderedCount += nextTokens.length;
  mosaicGrid.appendChild(fragment);
  pumpSolarianMosaicLoadQueue();

  requestAnimationFrame(() => {
    applySolarianMosaicLayout(mosaicGrid, currentSolarianMosaicRenderedCount);
  });
}

function handleSolarianMosaicScroll(event) {
  maybeAppendSolarianMosaicBatch(event.currentTarget);
}

function fillSolarianMosaicViewport(mosaicGrid) {
  if (!mosaicGrid) return;

  let safety = 0;
  while (
    currentSolarianMosaicRenderedCount < currentSolarianMosaicTokens.length &&
    mosaicGrid.scrollHeight <= mosaicGrid.clientHeight + 40 &&
    safety < 10
  ) {
    maybeAppendSolarianMosaicBatch(mosaicGrid, true);
    safety += 1;
  }
}

function setInventoryHeader(userName, showProfileButton, userId) {
  const title = document.getElementById('inventoryTitle');
  const profileButton = document.getElementById('inventoryProfileButton');
  const avatar = document.getElementById('inventoryAvatar');
  const tag = document.getElementById('inventoryTag');
  if (title) {
    title.textContent = userName ? `${userName}'s Inventory` : 'Inventory';
  }
  if (profileButton) profileButton.style.display = showProfileButton ? 'inline-flex' : 'none';
  hydrateUserAvatar(userId, avatar, tag);
}

const inventoryProfileButton = document.getElementById('inventoryProfileButton');
if (inventoryProfileButton) {
  inventoryProfileButton.addEventListener('click', () => {
    if (!currentProfileUserId) {
      alert('No profile selected.');
      return;
    }
    fetchUserHoldingsFor(currentProfileUserId);
    if (typeof showSection === 'function') {
      showSection('userProfileSection', { profileUserId: currentProfileUserId });
    }
  });
}

const titleOrder = [
  'commander',
  'spy',
  'pilot',
  'monitor',
  'prospector',
  'guard',
  'squad leader',
  'administrator',
  'drone',
];

function renderUserHoldings(holder) {
  const grid = document.getElementById('userHoldingsGrid');
  const viewButton = document.getElementById('viewSolariansButton');
  const downloadButton = document.getElementById('downloadSolariansButton');

  if (!grid) return;

  const tokens = Array.isArray(holder?.tokens) ? holder.tokens : [];
  currentUserTokens = tokens;
  queueSolarianImagePreloads(tokens);
  if (viewButton) {
    viewButton.innerHTML = buildButtonIconMarkup(
      'fa-solid fa-people-group',
      `View All ${tokens.length} Solarian${tokens.length === 1 ? '' : 's'}`
    );
    viewButton.disabled = tokens.length === 0;
  }
  if (downloadButton) {
    const imageCount = tokens.filter((token) => token?.metadata?.image).length;
    downloadButton.innerHTML = buildButtonIconMarkup(
      'fa-solid fa-download',
      `Download Grid (${imageCount})`
    );
    downloadButton.disabled = imageCount === 0;
  }

  grid.innerHTML = '';

  if (!tokens.length) {
    grid.innerHTML = '<div class="empty-state">No Solarians found for this profile.</div>';
    return;
  }

  const columns = [];
  let columnCount = 1;
  if (window.matchMedia('(min-width: 1200px)').matches) {
    columnCount = 3;
  } else if (window.matchMedia('(min-width: 900px)').matches) {
    columnCount = 2;
  }
  for (let i = 0; i < columnCount; i += 1) {
    const col = document.createElement('div');
    col.className = 'holdings-column';
    columns.push(col);
    grid.appendChild(col);
  }

  const normalizeTitle = (value) => safeText(value, '').toLowerCase().trim();
  const grouped = {};
  tokens.forEach((token) => {
    const attrs = Array.isArray(token?.metadata?.attributes) ? token.metadata.attributes : [];
    const titleAttr = attrs.find((attr) => normalizeTitle(attr.trait_type) === 'title');
    const titleValue = normalizeTitle(titleAttr?.value) || 'unknown';
    if (!grouped[titleValue]) grouped[titleValue] = [];
    grouped[titleValue].push(token);
  });

  const orderedTitles = [
    ...titleOrder.filter((title) => grouped[title]?.length),
    ...Object.keys(grouped).filter((title) => !titleOrder.includes(title)),
  ];

  orderedTitles.forEach((titleKey, index) => {
    const section = document.createElement('details');
    section.className = 'title-section';
    section.open = false;

    const summary = document.createElement('summary');
    summary.className = 'title-summary';
    summary.textContent = `${titleKey} (${grouped[titleKey].length})`;
    section.appendChild(summary);

    const sectionGrid = document.createElement('div');
    sectionGrid.className = 'holdings-grid';

    grouped[titleKey].forEach((token) => {
      const card = document.createElement('div');
      card.className = 'holding-card';

      const attrs = Array.isArray(token?.metadata?.attributes) ? token.metadata.attributes : [];

      const image = document.createElement('img');
      image.className = 'holding-image';
      image.alt = 'Solarian';
      if (token?.metadata?.image) {
        applySolarianImageSource(image, token.metadata.image);
      }
      if (token?.mint) {
        image.style.cursor = 'pointer';
        image.addEventListener('click', () => {
          window.open(`https://solscan.io/token/${token.mint}`, '_blank');
        });
      }

      const details = document.createElement('details');
      details.className = 'holding-details';

      const summary = document.createElement('summary');
      summary.className = 'holding-summary';
      summary.textContent = 'Details';
      details.appendChild(summary);

      const metaWrap = document.createElement('div');
      metaWrap.className = 'holding-meta';

      const subtitle = document.createElement('div');
      subtitle.className = 'holding-subtitle';
      const mintNumber = attrs.find(
        (attr) => safeText(attr.trait_type, '').toLowerCase() === 'mint #'
      );
      subtitle.textContent = mintNumber
        ? `Mint #${safeText(mintNumber.value, 'N/A')}`
        : 'Mint #N/A';

      metaWrap.appendChild(subtitle);
      // Mint hash is accessible via the image link to Solscan.

      const attrsWrap = document.createElement('div');
      attrsWrap.className = 'holding-attrs';
      attrs
        .filter((attr) => {
          const trait = safeText(attr.trait_type, '').toLowerCase();
          return trait !== 'title' && trait !== 'mint #';
        })
        .forEach((attr) => {
      const pill = document.createElement('div');
      pill.className = 'holding-attr';
      const label = attr.trait_type ? `${attr.trait_type}: ` : '';
      pill.textContent = `${label}${safeText(attr.value, 'N/A')}`;
      attrsWrap.appendChild(pill);
    });

      details.appendChild(metaWrap);
      if (attrsWrap.childElementCount) {
        details.appendChild(attrsWrap);
      }

      card.appendChild(image);
      card.appendChild(details);

      sectionGrid.appendChild(card);
    });

    section.appendChild(sectionGrid);
    const targetColumn = columns[index % columns.length];
    targetColumn.appendChild(section);
  });
}

function renderSolarianMosaic(tokens) {
  const mosaicGrid = document.getElementById('solarianMosaicGrid');
  if (!mosaicGrid) return;

  if (solarianMosaicImageObserver) {
    solarianMosaicImageObserver.disconnect();
    solarianMosaicImageObserver = null;
  }

  mosaicGrid.innerHTML = '';
  mosaicGrid.classList.remove(
    'mosaic-count-1',
    'mosaic-count-2',
    'mosaic-count-3',
    'mosaic-count-10',
    'mosaic-count-20'
  );
  mosaicGrid.style.removeProperty('grid-template-columns');
  mosaicGrid.style.removeProperty('grid-template-rows');
  mosaicGrid.style.removeProperty('grid-auto-rows');
  mosaicGrid.removeEventListener('scroll', handleSolarianMosaicScroll);
  mosaicGrid.scrollTop = 0;

  const count = Array.isArray(tokens) ? tokens.length : 0;
  currentSolarianMosaicTokens = Array.isArray(tokens)
    ? tokens.filter((token) => token?.metadata?.image)
    : [];
  currentSolarianMosaicRenderedCount = 0;
  solarianMosaicLoadQueue.length = 0;
  solarianMosaicActiveLoadCount = 0;
  if (count <= 1) {
    mosaicGrid.classList.add('mosaic-count-1');
  } else if (count <= 2) {
    mosaicGrid.classList.add('mosaic-count-2');
  } else if (count <= 3) {
    mosaicGrid.classList.add('mosaic-count-3');
  } else if (count <= 10) {
    mosaicGrid.classList.add('mosaic-count-10');
  } else if (count <= 20) {
    mosaicGrid.classList.add('mosaic-count-20');
  }

  maybeAppendSolarianMosaicBatch(mosaicGrid, true);
  requestAnimationFrame(() => {
    fillSolarianMosaicViewport(mosaicGrid);
    requestAnimationFrame(() => {
      fillSolarianMosaicViewport(mosaicGrid);
    });
  });
  if (currentSolarianMosaicTokens.length > currentSolarianMosaicRenderedCount) {
    mosaicGrid.addEventListener('scroll', handleSolarianMosaicScroll);
  }
}

function loadSolarianExportImage(imageUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('load', () => resolve(image), { once: true });
    image.addEventListener('error', () => reject(new Error(`Could not load ${imageUrl}`)), { once: true });
    image.src = imageUrl;
  });
}

async function loadSolarianExportImages(tokens, onProgress) {
  const images = new Array(tokens.length).fill(null);
  let nextIndex = 0;
  let completed = 0;
  const workerCount = Math.min(6, tokens.length);

  const worker = async () => {
    while (nextIndex < tokens.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        images[index] = await loadSolarianExportImage(tokens[index].metadata.image);
      } catch (error) {
        console.warn('Solarian grid export skipped an image:', error);
      } finally {
        completed += 1;
        onProgress(completed, tokens.length);
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, worker));
  return images;
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('The browser could not create the PNG.'));
      }, 'image/png');
    } catch (error) {
      reject(error);
    }
  });
}

async function downloadSolarianGrid(tokens, button) {
  const exportTokens = Array.isArray(tokens)
    ? tokens.filter((token) => token?.metadata?.image)
    : [];
  if (!exportTokens.length || !button) return;

  const setButtonLabel = (label) => {
    button.innerHTML = buildButtonIconMarkup('fa-solid fa-download', label);
  };
  button.disabled = true;
  setButtonLabel(`Preparing 0/${exportTokens.length}`);

  try {
    const images = await loadSolarianExportImages(exportTokens, (completed, total) => {
      setButtonLabel(`Preparing ${completed}/${total}`);
    });

    // Keep the result landscape-oriented while staying inside broadly supported
    // browser canvas limits. Animated sources are intentionally captured as stills.
    const columns = Math.max(1, Math.ceil(Math.sqrt(exportTokens.length * (16 / 9))));
    const rows = Math.ceil(exportTokens.length / columns);
    const maxDimension = 6144;
    const maxPixelArea = 32000000;
    const tileSize = Math.max(1, Math.min(
      320,
      Math.floor(maxDimension / columns),
      Math.floor(maxDimension / rows),
      Math.floor(Math.sqrt(maxPixelArea / (columns * rows)))
    ));
    const gap = Math.max(1, Math.round(tileSize * 0.0125));
    const canvas = document.createElement('canvas');
    canvas.width = (columns * tileSize) + ((columns + 1) * gap);
    canvas.height = (rows * tileSize) + ((rows + 1) * gap);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is not supported by this browser.');

    context.fillStyle = '#242a3d';
    context.fillRect(0, 0, canvas.width, canvas.height);
    images.forEach((image, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      const x = gap + (column * (tileSize + gap));
      const y = gap + (row * (tileSize + gap));

      if (!image) {
        context.fillStyle = '#343b52';
        context.fillRect(x, y, tileSize, tileSize);
        return;
      }

      const scale = Math.min(tileSize / image.naturalWidth, tileSize / image.naturalHeight);
      const width = image.naturalWidth * scale;
      const height = image.naturalHeight * scale;
      context.drawImage(
        image,
        x + ((tileSize - width) / 2),
        y + ((tileSize - height) / 2),
        width,
        height
      );
    });

    setButtonLabel('Creating PNG');
    const pngBlob = await canvasToPngBlob(canvas);
    const downloadUrl = URL.createObjectURL(pngBlob);
    const link = document.createElement('a');
    const ownerName = safeText(currentProfileUsername, 'solarians')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'solarians';
    link.href = downloadUrl;
    link.download = `${ownerName}-solarian-grid.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);

    const failedCount = images.filter((image) => !image).length;
    if (failedCount) {
      showStyledAlert(`Downloaded the grid. ${failedCount} image${failedCount === 1 ? '' : 's'} could not be loaded.`, 5000);
    }
  } catch (error) {
    console.error('Failed to download Solarian grid:', error);
    showStyledAlert('Could not create the image grid. Please try again.', 5000);
  } finally {
    button.disabled = false;
    setButtonLabel(`Download Grid (${exportTokens.length})`);
  }
}

function applySolarianMosaicLayout(mosaicGrid, count) {
  if (!mosaicGrid || count <= 0) return;

  const gridWidth = mosaicGrid.clientWidth;
  const gridHeight = mosaicGrid.clientHeight;
  if (!gridWidth || !gridHeight) return;

  // For moderate counts, compute a near-square grid to maximize coverage.
  if (count <= 60) {
    let columns;
    let rows;

    if (count === 1) {
      columns = 1;
      rows = 1;
    } else if (count <= 3) {
      columns = 2;
      rows = 2;
    } else {
      const aspect = gridWidth / gridHeight;
      columns = Math.max(2, Math.ceil(Math.sqrt(count * aspect)));
      rows = Math.ceil(count / columns);
      if (rows === 1) {
        rows = 2;
        columns = Math.ceil(count / rows);
      }
    }

    mosaicGrid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
    mosaicGrid.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
    mosaicGrid.style.gridAutoRows = '1fr';
    return;
  }

  // For large counts, fall back to fixed sizing + scroll (CSS defaults).
  mosaicGrid.style.removeProperty('grid-template-columns');
  mosaicGrid.style.removeProperty('grid-template-rows');
  mosaicGrid.style.removeProperty('grid-auto-rows');
}

async function loadUserHoldingsFromUrl(fetchUrl, fallbackUserId = null, routePath = null) {
  const grid = document.getElementById('userHoldingsGrid');
  const profileTitle = document.getElementById('userProfileTitle');
  const profileAvatar = document.getElementById('userProfileAvatar');
  const profileTag = document.getElementById('userProfileTag');
  if (!grid) return;

  const version = ++profileLoadVersion;
  if (messageProfileButton) messageProfileButton.hidden = true;
  if (rpsProfileButton) rpsProfileButton.hidden = true;
  currentProfileUserId = fallbackUserId || null;
  currentProfileUsername = null;
  currentProfileRoutePath = routePath || (fallbackUserId ? encodeURIComponent(fallbackUserId) : null);
  renderUserProfileDetails(null);
  resetUserProfileRps();
  syncEditProfileButtonVisibility();

  grid.innerHTML = '<div class="empty-state">Loading holdings...</div>';

  if (!fetchUrl) {
    grid.innerHTML = '<div class="empty-state">No profile identifier found.</div>';
    if (profileTitle) profileTitle.textContent = '👤 User Profile';
    hydrateUserAvatar(null, profileAvatar, profileTag);
    syncEditProfileButtonVisibility();
    return;
  }

  try {
    const response = await fetch(fetchUrl, {
      headers: getAuthHeaders(),
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch holder data: ${response.statusText}`);
    }

    const holder = await response.json();
    if (version !== profileLoadVersion) return;
    if (!holder) {
      grid.innerHTML = '<div class="empty-state">No verified holder profile found.</div>';
      if (profileTitle) profileTitle.textContent = 'User Profile';
      hydrateUserAvatar(fallbackUserId, profileAvatar, profileTag);
      renderUserProfileDetails(null);
      syncEditProfileButtonVisibility();
      return;
    }

    const resolvedUserId = holder.discordId ? String(holder.discordId) : fallbackUserId;
    let username = holder.username || holder.twitterHandle || holder.walletAddress || resolvedUserId;
    if (resolvedUserId) {
      if (resolvedUserId === localStorage.getItem('discordUserID')) {
        username = localStorage.getItem('username') || username;
      } else if (!holder.username) {
        username = await resolveUsername(resolvedUserId);
      }
    }

    if (version !== profileLoadVersion) return;
    currentProfileUserId = resolvedUserId || null;
    currentProfileUsername = username || resolvedUserId || null;
    currentProfileRoutePath = routePath || buildUsernameRoutePath(holder.username, resolvedUserId);

    if (profileTitle) {
      const nameLabel = username || resolvedUserId || 'User';
      profileTitle.textContent = `${nameLabel}'s Profile`;
    }
    hydrateUserAvatar(resolvedUserId, profileAvatar, profileTag);
    renderUserProfileDetails(holder);
    void renderUserProfileProgression(resolvedUserId, version);
    void loadUserProfileRps(resolvedUserId, version);
    syncEditProfileButtonVisibility();
    if (messageProfileButton) messageProfileButton.hidden = !canMessageMember(resolvedUserId);
    if (rpsProfileButton) rpsProfileButton.hidden = !canMessageMember(resolvedUserId);

    renderUserHoldings(holder);
  } catch (error) {
    if (version !== profileLoadVersion) return;
    console.error('Error loading holdings:', error);
    grid.innerHTML = '<div class="empty-state">Could not load holdings data.</div>';
    if (profileTitle) profileTitle.textContent = 'User Profile';
    hydrateUserAvatar(fallbackUserId, profileAvatar, profileTag);
    renderUserProfileDetails(null);
    syncEditProfileButtonVisibility();
  }
}

async function fetchUserHoldingsFor(userId) {
  if (!userId) {
    return loadUserHoldingsFromUrl(null, null, null);
  }
  return loadUserHoldingsFromUrl(
    `/api/holder/${encodeURIComponent(userId)}`,
    String(userId),
    encodeURIComponent(userId)
  );
}

async function fetchUserHoldingsByWallet(walletAddress) {
  const normalizedWallet = String(walletAddress || '').trim();
  if (!normalizedWallet) {
    return loadUserHoldingsFromUrl(null, null, null);
  }
  return loadUserHoldingsFromUrl(
    `/api/holder/wallet/${encodeURIComponent(normalizedWallet)}`,
    null,
    `wallet/${encodeURIComponent(normalizedWallet)}`
  );
}

async function fetchUserHoldingsByTwitter(twitterHandle) {
  const normalizedHandle = String(twitterHandle || '').trim().replace(/^@+/, '');
  if (!normalizedHandle) {
    return loadUserHoldingsFromUrl(null, null, null);
  }
  return loadUserHoldingsFromUrl(
    `/api/holder/twitter/${encodeURIComponent(normalizedHandle)}`,
    null,
    `twitter/${encodeURIComponent(normalizedHandle)}`
  );
}

async function fetchUserHoldingsByUsername(username) {
  const normalizedUsername = String(username || '').trim();
  if (!normalizedUsername) {
    return loadUserHoldingsFromUrl(null, null, null);
  }
  return loadUserHoldingsFromUrl(
    `/api/holder/username/${encodeURIComponent(normalizedUsername)}`,
    null,
    `username/${encodeURIComponent(normalizedUsername)}`
  );
}

async function fetchUserHoldingsByProfileRoute(routePath) {
  const cleanRoutePath = String(routePath || '').trim();
  if (!cleanRoutePath) {
    return fetchUserHoldings();
  }

  if (!cleanRoutePath.includes('/')) {
    if (/^\d{15,25}$/.test(cleanRoutePath)) {
      return fetchUserHoldingsFor(decodeURIComponent(cleanRoutePath));
    }
    return fetchUserHoldingsByUsername(decodeURIComponent(cleanRoutePath));
  }

  const [routeType, ...routeTail] = cleanRoutePath.split('/');
  const routeValue = decodeURIComponent(routeTail.join('/'));

  if (routeType === 'wallet' && routeValue) {
    return fetchUserHoldingsByWallet(routeValue);
  }
  if (routeType === 'twitter' && routeValue) {
    return fetchUserHoldingsByTwitter(routeValue);
  }
  if (routeType === 'username' && routeValue) {
    return fetchUserHoldingsByUsername(routeValue);
  }
  return fetchUserHoldingsFor(decodeURIComponent(cleanRoutePath));
}

async function fetchUserHoldings() {
  const discordUserId = localStorage.getItem('discordUserID');
  const username = localStorage.getItem('username');
  if (username) {
    return fetchUserHoldingsByUsername(username);
  }
  return fetchUserHoldingsFor(discordUserId);
}

const viewProfileInventoryButton = document.getElementById('viewProfileInventoryButton');
if (viewProfileInventoryButton) {
  viewProfileInventoryButton.addEventListener('click', () => {
    const localUserId = localStorage.getItem('discordUserID');
    const targetUserId = currentProfileUserId || localUserId;

    if (!targetUserId) {
      alert('No profile selected.');
      return;
    }

    if (targetUserId === localUserId) {
      if (typeof fetchInventory === 'function') {
        fetchInventory();
      }
      if (typeof showSection === 'function') {
        showSection('inventorySection');
      }
    } else {
      fetchUserInventory(targetUserId);
    }
  });
}

const editUserProfileButton = document.getElementById('editUserProfileButton');
if (editUserProfileButton) {
  editUserProfileButton.addEventListener('click', openEditProfileModal);
}















//========================
// Raffles
//========================
(function () {
  const showRafflesButton = document.getElementById("showRafflesButton");
  const rafflesSection = document.getElementById("rafflesSection");
  const rafflesList = document.getElementById("rafflesList");
  const rafflesBackButton = rafflesSection?.querySelector(".back-button");

  // Prevent multiple API calls
  let isRaffleListLoading = false;

  // Ensure only one event listener exists
  if (showRafflesButton) {
    showRafflesButton.removeEventListener("click", handleShowRaffles);
    showRafflesButton.addEventListener("click", handleShowRaffles);
  }

  async function handleShowRaffles() {
    showSection("rafflesSection");
    await populateRaffleList();
  }

  if (rafflesBackButton) {
    rafflesBackButton.addEventListener("click", () => {
      showSection("landingPage");
    });
  }

  async function populateRaffleList() {
    if (isRaffleListLoading) return;
    isRaffleListLoading = true;

    rafflesList.innerHTML = ""; // Clears old items before rendering

    try {
      const [shopResponse, activeResponse] = await Promise.all([
        fetch("/api/shop"),
        fetch("/api/raffles/active"),
      ]);
      const data = await shopResponse.json();
      const activeRaffles = await activeResponse.json();
      const activeNames = new Set(
        (Array.isArray(activeRaffles) ? activeRaffles : [])
          .map((raffle) => String(raffle?.name || "").trim().toLowerCase())
          .filter(Boolean)
      );

      // Group by name and sum quantities
      const raffleMap = new Map();
      data.forEach((item) => {
        if (item.name.toLowerCase().includes("raffle ticket")) {
          const normalizedName = item.name.trim().toLowerCase(); // Normalize names
          const baseName = normalizedName.replace(/\s*raffle ticket\s*$/i, "").trim();
          if (!activeNames.has(baseName)) {
            return;
          }

          if (raffleMap.has(normalizedName)) {
            raffleMap.get(normalizedName).quantity += item.quantity; // Merge quantities
          } else {
            raffleMap.set(normalizedName, { ...item, originalName: item.name }); // Store with original name
          }
        }
      });

      const groupedRaffles = Array.from(raffleMap.values());

      if (groupedRaffles.length === 0) {
        rafflesList.innerHTML =
          "<p style='text-align: center;'>No raffle tickets available at the moment.</p>";
        return;
      }

      // Render unique grouped items
      groupedRaffles.forEach((item) => {
        const itemWrapper = document.createElement("div");
        itemWrapper.className = "raffle-item-wrapper";

        const itemContainer = document.createElement("div");
        itemContainer.className = "raffle-item";
        itemContainer.style.cursor = "pointer";

        const detailsSpan = document.createElement("span");
        detailsSpan.innerHTML = `<strong>${item.originalName}</strong> - ${formatShopPrice(item)} | QTY: ${item.quantity}`;
        itemContainer.appendChild(detailsSpan);

        const descriptionSpan = document.createElement("span");
        descriptionSpan.innerHTML = item.description.replace(
          /\[([^\]]+)\]\(([^)]+)\)/g,
          '<a href="$2" target="_blank" class="link">$1</a>'
        );
        itemContainer.appendChild(descriptionSpan);

        // Attach purchase confirmation on click
        itemContainer.addEventListener("click", () => showRaffleConfirmation(item));

        itemWrapper.appendChild(itemContainer);
        rafflesList.appendChild(itemWrapper);
      });
    } catch (error) {
      console.error("Error fetching raffle tickets:", error);
      rafflesList.innerHTML =
        "<p style='text-align: center;'>Failed to load raffle tickets. Please try again later.</p>";
    } finally {
      isRaffleListLoading = false;
    }
  }

  /**
 * Show a confirmation modal before purchasing raffle tickets with quantity input.
 * @param {Object} item - Raffle item details.
 */
  function showRaffleConfirmation(item) {
    const modalOverlay = document.createElement("div");
    modalOverlay.className = "modal-overlay";
  
    const modalBox = document.createElement("div");
    modalBox.className = "modal-box";
    modalBox.innerHTML = `
      <h2>CONFIRM PURCHASE</h2>
      <p>How many <strong>${item.originalName}</strong> would you like to buy?</p>
      <p>Price per ticket: ${formatShopPrice(item)}</p>
      <input type="number" id="raffleQuantity" min="1" value="1" style="margin: 10px 0; width: 100%; padding: 6px;" />
      <p id="totalCost">Total: ${formatShopPrice(item)}</p>
      <div class="modal-buttons">
        <button class="confirm-button" id="confirmRafflePurchase">CONFIRM</button>
        <button class="cancel-button" id="cancelRafflePurchase">CANCEL</button>
      </div>
    `;
  
    modalOverlay.appendChild(modalBox);
    document.body.appendChild(modalOverlay);
  
    const quantityInput = document.getElementById("raffleQuantity");
    const totalCostDisplay = document.getElementById("totalCost");
  
    quantityInput.addEventListener("input", () => {
      const quantity = parseInt(quantityInput.value, 10) || 1;
      totalCostDisplay.textContent = `Total: ${formatShopPrice(item, quantity)}`;
    });
  
    document.getElementById("confirmRafflePurchase").addEventListener("click", () => {
      const quantity = parseInt(quantityInput.value, 10);
      if (isNaN(quantity) || quantity < 1) {
        alert("Please enter a valid quantity.");
        return;
      }
      modalOverlay.remove();
      buyRaffleTicket(item.originalName, quantity, item.price);
    });
  
    document.getElementById("cancelRafflePurchase").addEventListener("click", () => {
      modalOverlay.remove();
    });
  }
  
  /**
   * Send purchase request for the raffle tickets.
   * @param {string} itemName - Name of the raffle ticket.
   * @param {number} quantity - Number of tickets to buy.
   * @param {number} price - Price per ticket (for display only).
   */
  async function buyRaffleTicket(itemName, quantity, price) {
    const token = localStorage.getItem("token");
    if (!token) {
      alert("You must be logged in to buy raffle tickets.");
      return;
    }
  
    try {
      const response = await fetch("/api/buy", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ itemName, quantity }),
      });
  
      const result = await response.json();
      if (response.ok) {
        const bonusTickets = Number(result?.bonusTickets || 0);
        const bonusMilestones = Array.isArray(result?.bonusMilestones) ? result.bonusMilestones : [];

        const purchaseMessage = result?.message || `✅ You bought ${quantity} "${itemName}" ticket(s).`;

        if (bonusTickets > 0 && bonusMilestones.length) {
          const milestoneText = bonusMilestones
            .map((m) => `${m.threshold}th (+${m.bonus})`)
            .join(", ");
          const bonusMessage =
            `🎟️ You hit ${milestoneText} for "${itemName}" and received ` +
            `${bonusTickets} free ticket(s).`;

          showConfirmationPopup(purchaseMessage, () => {
            showConfirmationPopup(bonusMessage);
          });
        } else {
          showConfirmationPopup(purchaseMessage);
        }

        fetchVoltBalance();
      } else {
        showConfirmationPopup(`❌ Purchase failed: ${result.error}`);
      }
    } catch (error) {
      console.error("Error processing raffle purchase:", error);
      showConfirmationPopup("❌ An error occurred while processing your purchase.");
    }
  }
  

/**
 * Show a confirmation message popup after purchase.
 * @param {string} message - The message to display.
 */
function showConfirmationPopup(message, onClose) {
  const modalOverlay = document.createElement("div");
  modalOverlay.className = "modal-overlay";

  const modalBox = document.createElement("div");
  modalBox.className = "modal-box";
  modalBox.innerHTML = `
    <p>${message}</p>
    <button class="confirm-button" id="closeModal">OK</button>
  `;

  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  document.getElementById("closeModal").addEventListener("click", () => {
    modalOverlay.remove();
    if (typeof onClose === "function") onClose();
  });
}

})();









// Daily Tasks Countdown Timer (Resets at Midnight EST/EDT)
// ---------------------------------------------------------

/**
 * Returns the absolute UTC timestamp (in milliseconds) for the upcoming midnight 
 * in New York (America/New_York) based on New York’s wall‐clock day.
 *
 * This function first “converts” the current time to New York time by using 
 * toLocaleString() with the appropriate timeZone. It then creates a Date object 
 * from that string (which is parsed as a local Date) and resets it to midnight. 
 * Because the conversion loses the actual New York offset, we compute the difference 
 * between the current absolute time and the parsed “New York time” and adjust accordingly.
 */
function getNextMidnightNY() {
  const now = new Date();
  // Convert current time to a string in New York’s timezone.
  // (The format “en-US” works reliably in most browsers.)
  const nowInNYString = now.toLocaleString("en-US", { timeZone: "America/New_York" });
  // Parse that string to get a Date object.
  // (This Date is created in the browser’s local timezone but its time reflects NY’s wall clock.)
  const nowNY = new Date(nowInNYString);
  
  // Create a Date for New York’s midnight today (using the NY wall-clock date)
  const nyMidnightToday = new Date(nowNY);
  nyMidnightToday.setHours(0, 0, 0, 0);
  
  // The upcoming NY midnight is the midnight of the next day.
  nyMidnightToday.setDate(nyMidnightToday.getDate() + 1);
  
  // Because nowNY was parsed in local time, we compute the offset difference between 
  // the true current time (now) and the parsed New York time (nowNY).
  const offsetDiff = now.getTime() - nowNY.getTime();
  
  // Adjust the NY midnight by that difference to get the correct absolute timestamp.
  return nyMidnightToday.getTime() + offsetDiff;
}

/**
 * Updates the countdown timer displayed on the page.
 * The timer shows the remaining time (HH:MM:SS) until midnight in New York.
 */
function updateCountdown() {
  const countdownElem = document.getElementById("countdownTimer");
  if (!countdownElem) return;

  const now = Date.now();
  const nextMidnightUTC = getNextMidnightNY();
  const diff = nextMidnightUTC - now;

  // When the countdown reaches (or passes) zero, force a refresh so the UI can reset.
  if (diff <= 0) {
    location.reload();
    return;
  }

  // Convert the difference into hours, minutes, and seconds.
  const hours = Math.floor(diff / (1000 * 60 * 60));
  const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
  const seconds = Math.floor((diff % (1000 * 60)) / 1000);

  countdownElem.innerText = `${hours.toString().padStart(2, '0')}:` +
                              `${minutes.toString().padStart(2, '0')}:` +
                              `${seconds.toString().padStart(2, '0')}`;
}

const dailyQuestDefinitions = [
  {
    key: 'firstMessage',
    label: '🎁 User\'s first message of the day receives a bonus of 8 Volts.',
    goal: 1,
  },
  {
    key: 'roboChatMessages',
    label: '💬 Send up to 16 messages in <a href="https://discord.com/channels/1014872741846974514/1015078531526574141" target="_blank" rel="noopener noreferrer">#robo-chat</a> to get charged up 1 Volt per message.',
    goal: 16,
  },
  {
    key: 'announcementReaction',
    label: '🤖 React to a new message in <a href="https://discord.com/channels/1014872741846974514/1015076041934520330" target="_blank" rel="noopener noreferrer">#announcements</a> or another announcement reward channel once per day.',
    goal: 1,
  },
  {
    key: 'updatesReaction',
    label: '🤖 React to a new message in <a href="https://discord.com/channels/1014872741846974514/1225077096335015936" target="_blank" rel="noopener noreferrer">#updates</a> once per day to receive 8 Volts.',
    goal: 1,
  },
  {
    key: 'rpsWins',
    label: '🪨 Use <code>/rps</code> to play rock paper scissors. First 3 wins of the day get a bonus 8 Volts.',
    goal: 3,
  },
];

const otherAutoQuestDefinitions = [
  {
    key: 'weeklyDaoCallLastReceivedAt',
    label: '🎙️ Join the weekly DAO call for at least 15 minutes to earn 40 Volts.',
    type: 'last-received',
  },
  {
    key: 'raffleBonus10Received',
    label: '🎟️ Buy 10 Raffle tickets get 1 free.',
    type: 'checkbox',
  },
  {
    key: 'raffleBonus25Received',
    label: '🎟️ Buy 25 Raffle tickets get 2 free.',
    type: 'checkbox',
  },
  {
    key: 'raffleBonus50Received',
    label: '🎟️ Buy 50 Raffle tickets get 3 free.',
    type: 'checkbox',
  },
];

function renderDailyQuestProgress(progress = {}) {
  const dailyTasksList = document.getElementById('dailyTasksList');
  if (!dailyTasksList) return;

  dailyTasksList.innerHTML = dailyQuestDefinitions.map((quest) => {
    const current = Math.max(0, Number(progress?.[quest.key]?.current || 0));
    const goal = Math.max(1, Number(progress?.[quest.key]?.goal || quest.goal));
    const completed = current >= goal;
    const statusLabel = goal === 1
      ? (completed ? '1 / 1' : '0 / 1')
      : `${Math.min(current, goal)} / ${goal}`;

    return `
      <li class="daily-quest-progress-row ${completed ? 'is-complete' : ''}">
        <label class="daily-quest-progress-main">
          <input type="checkbox" class="daily-quest-progress-check" ${completed ? 'checked' : ''} disabled />
          <span class="daily-quest-progress-text">${quest.label}</span>
        </label>
        <span class="daily-quest-progress-count">${statusLabel}</span>
      </li>
    `;
  }).join('');
}

function formatQuestRewardDate(timestampSeconds) {
  const timestamp = Number(timestampSeconds || 0);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 'Never';

  return new Date(timestamp * 1000).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function renderOtherAutoQuestProgress(otherProgress = {}) {
  const autoTasksList = document.getElementById('autoTasksList');
  if (!autoTasksList) return;

  autoTasksList.innerHTML = otherAutoQuestDefinitions.map((quest) => {
    if (quest.type === 'last-received') {
      const lastReceived = formatQuestRewardDate(otherProgress?.[quest.key]);
      return `
        <li class="daily-quest-progress-row">
          <div class="daily-quest-progress-main">
            <span class="daily-quest-progress-text">${quest.label}</span>
          </div>
          <span class="other-quest-last-received">Last received: ${lastReceived}</span>
        </li>
      `;
    }

    const completed = Boolean(otherProgress?.[quest.key]);
    return `
      <li class="daily-quest-progress-row ${completed ? 'is-complete' : ''}">
        <label class="daily-quest-progress-main">
          <input type="checkbox" class="daily-quest-progress-check" ${completed ? 'checked' : ''} disabled />
          <span class="daily-quest-progress-text">${quest.label}</span>
        </label>
      </li>
    `;
  }).join('');
}

async function loadDailyQuestProgress() {
  renderDailyQuestProgress({});
  renderOtherAutoQuestProgress({});

  const token = localStorage.getItem('token');
  if (!token) return;

  try {
    const response = await fetch('/api/auto-quests/progress', {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    const progress = await response.json();
    if (!response.ok) {
      throw new Error(progress.message || 'Failed to load quest progress.');
    }
    renderDailyQuestProgress(progress);
    renderOtherAutoQuestProgress(progress?.otherAutoQuests || {});
  } catch (error) {
    console.error('Error loading auto quest progress:', error);
  }
}

// Starts (or restarts) the countdown timer.
let countdownInterval;
function startCountdownTimer() {
  updateCountdown();
  loadDailyQuestProgress();
  if (countdownInterval) clearInterval(countdownInterval);
  countdownInterval = setInterval(updateCountdown, 1000);
}

// Start the countdown when the page loads.
document.addEventListener("DOMContentLoaded", startCountdownTimer);

// Optional: If your UI uses a button to show daily tasks.
const showDailyTasksButton = document.getElementById('showDailyTasksButton');
if (showDailyTasksButton) {
  showDailyTasksButton.addEventListener('click', () => {
    showSection('dailyTasksPage'); // Assumes you have a function to display the desired section.
    startCountdownTimer();
  });
}


// ------------------------------
// Console Section with Rolling Updates & Mobile Log Limit
// ------------------------------
const showConsoleButton = document.getElementById("showConsoleButton");
const consoleLevelFilter = document.getElementById('consoleLevelFilter');
const consoleSearchInput = document.getElementById('consoleSearchInput');
const consolePauseButton = document.getElementById('consolePauseButton');
const consoleLogCount = document.getElementById('consoleLogCount');
let consoleUpdateInterval = null;
let consoleLogEntries = [];
let consoleUpdatesPaused = false;

if (showConsoleButton) {
  showConsoleButton.addEventListener("click", () => {
    showSection("consoleSection");
    fetchAndDisplayConsoleLogs();
    startConsoleUpdates();
  });
}

function renderConsoleLogs() {
  const consoleLogs = document.getElementById('consoleLogs');
  if (!consoleLogs) return;

  const selectedLevel = consoleLevelFilter?.value || 'standard';
  const searchTerm = consoleSearchInput?.value.trim().toLowerCase() || '';
  const visibleLogs = consoleLogEntries.filter((entry) => {
    const matchesLevel = selectedLevel === 'all'
      || (selectedLevel === 'standard' && entry.level !== 'debug')
      || entry.level === selectedLevel;
    return matchesLevel && (!searchTerm || entry.message.toLowerCase().includes(searchTerm));
  });

  consoleLogs.replaceChildren();
  if (visibleLogs.length === 0) {
    const emptyState = document.createElement('li');
    emptyState.className = 'console-empty-state';
    emptyState.textContent = searchTerm ? 'No logs match these filters.' : 'No logs available.';
    consoleLogs.appendChild(emptyState);
  } else {
    visibleLogs.forEach((entry) => {
      const item = document.createElement('li');
      item.className = `log-item log-${entry.level}`;

      const header = document.createElement('div');
      header.className = 'log-item-header';
      const level = document.createElement('span');
      level.className = 'log-level';
      level.textContent = entry.level;
      const time = document.createElement('time');
      time.className = 'log-time';
      if (entry.timestamp) {
        const parsedDate = new Date(entry.timestamp);
        if (!Number.isNaN(parsedDate.getTime())) {
          time.dateTime = parsedDate.toISOString();
          time.textContent = parsedDate.toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            second: '2-digit',
          });
        } else {
          time.textContent = 'Unknown time';
        }
      } else {
        time.textContent = 'Unknown time';
      }
      header.append(level, time);

      if (entry.repeatCount > 1) {
        const repeats = document.createElement('span');
        repeats.className = 'log-repeat-count';
        repeats.textContent = `×${entry.repeatCount}`;
        header.appendChild(repeats);
      }

      const message = document.createElement('p');
      message.className = 'log-message';
      message.textContent = entry.message;
      item.append(header, message);

      if (entry.details) {
        const details = document.createElement('details');
        details.className = 'log-details';
        const summary = document.createElement('summary');
        summary.textContent = 'Technical details';
        const detailText = document.createElement('pre');
        detailText.textContent = entry.details;
        details.append(summary, detailText);
        item.appendChild(details);
      }
      consoleLogs.appendChild(item);
    });
  }

  if (consoleLogCount) {
    consoleLogCount.textContent = `${visibleLogs.length} of ${consoleLogEntries.length} entries`;
  }
  const consoleBox = consoleLogs.closest('.console-box');
  if (consoleBox) consoleBox.scrollTop = consoleBox.scrollHeight;
}

async function fetchAndDisplayConsoleLogs() {
  if (consoleUpdatesPaused) return;
  try {
    const response = await fetch('/api/console?limit=80');
    if (!response.ok) {
      throw new Error('Failed to fetch console logs');
    }
    const payload = await response.json();
    consoleLogEntries = (Array.isArray(payload) ? payload : payload.logs || []).map((entry) => ({
      timestamp: entry.timestamp || null,
      level: ['debug', 'info', 'warn', 'error'].includes(entry.level) ? entry.level : 'info',
      message: String(entry.message || 'Unknown message'),
      details: entry.details ? String(entry.details) : '',
      repeatCount: Math.max(1, Number(entry.repeatCount || 1)),
    }));
    renderConsoleLogs();
  } catch (error) {
    console.error("Error fetching console logs:", error);
    const consoleLogs = document.getElementById("consoleLogs");
    if (consoleLogs) {
      consoleLogs.replaceChildren();
      const errorItem = document.createElement('li');
      errorItem.className = 'console-empty-state log-error';
      errorItem.textContent = 'Could not load logs. Please try again later.';
      consoleLogs.appendChild(errorItem);
    }
  }
}

function startConsoleUpdates() {
  if (consoleUpdateInterval) clearInterval(consoleUpdateInterval);
  consoleUpdateInterval = setInterval(fetchAndDisplayConsoleLogs, 10000);
}

consoleLevelFilter?.addEventListener('change', renderConsoleLogs);
consoleSearchInput?.addEventListener('input', renderConsoleLogs);
consolePauseButton?.addEventListener('click', () => {
  consoleUpdatesPaused = !consoleUpdatesPaused;
  consolePauseButton.textContent = consoleUpdatesPaused ? 'Resume' : 'Pause';
  consolePauseButton.classList.toggle('is-paused', consoleUpdatesPaused);
  if (!consoleUpdatesPaused) fetchAndDisplayConsoleLogs();
});

// Stop updates when leaving the console section
function stopConsoleUpdates() {
  if (consoleUpdateInterval) {
    clearInterval(consoleUpdateInterval);
    consoleUpdateInterval = null;
  }
}

// Detect when user leaves the console section (assumes elements with class "back-button" exist)
document.querySelectorAll(".back-button").forEach(button => {
  button.addEventListener("click", stopConsoleUpdates);
});

// Helper function to detect if the user is on a mobile device
function isMobileDevice() {
  return /Mobi|Android|iPhone|iPad|iPod/.test(navigator.userAgent);
}


// ===========================
// Robot Oil Market Section
// ===========================

const showRobotOilButton = document.getElementById("showRobotOilButton");
const marketBuyButton = document.getElementById("marketBuyButton");
const marketSellButton = document.getElementById("marketSellButton");
const offerSaleButton = document.getElementById("offerSaleButton");
const offerPurchaseButton = document.getElementById("offerBuyButton");

if (showRobotOilButton) showRobotOilButton.addEventListener("click", showRobotOilMarket);
if (marketBuyButton) marketBuyButton.addEventListener("click", prepareMarketBuy);
if (marketSellButton) marketSellButton.addEventListener("click", prepareMarketSell);
if (offerSaleButton) offerSaleButton.addEventListener("click", () => showOfferModal('sale'));
if (offerPurchaseButton) offerPurchaseButton.addEventListener("click", () => showOfferModal('purchase'));

function customConfirm(message, onConfirm, onCancel) {
  const modalOverlay = document.createElement("div");
  modalOverlay.className = "modal-overlay";

  const modalBox = document.createElement("div");
  modalBox.className = "modal-box";
  modalBox.innerHTML = `
    <h2>Confirm</h2>
    <p>${message}</p>
    <div style="margin-top: 10px;">
      <button class="confirm-button">Yes</button>
      <button class="cancel-button">No</button>
    </div>
  `;

  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  const yesButton = modalBox.querySelector(".confirm-button");
  const noButton = modalBox.querySelector(".cancel-button");

  yesButton.addEventListener("click", () => {
    onConfirm();
    modalOverlay.remove();
  });

  noButton.addEventListener("click", () => {
    if (onCancel) onCancel();
    modalOverlay.remove();
  });
}

async function handleMarketBuy(endpoint) {
  const token = localStorage.getItem("token");
  if (!token) return alert('You must be logged in!');

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ quantity: 1 }),
    });

    const result = await response.json();
    if (response.ok) {
      showConfirmationPopup(result.message || '✅ Market action successful!');
      fetchVoltBalance();
      await loadOrderBook();
    } else {
      showConfirmationPopup(`❌ Market action failed: ${result.error}`);
    }
  } catch (error) {
    console.error('Error processing market order:', error);
    showConfirmationPopup('❌ Failed to process market order.');
  }
}

async function prepareMarketBuy() {
  try {
    const response = await fetch('/api/oil-market');
    const listings = await response.json();
    const loggedInUserId = localStorage.getItem('discordUserID');

    const sellOrders = listings.filter(l => l.type === 'sale');
    if (sellOrders.length === 0) return showConfirmationPopup('❌ No sell listings available.');

    sellOrders.sort((a, b) => a.price_per_unit - b.price_per_unit);
    const cheapest = sellOrders[0];

    if (loggedInUserId && cheapest.seller_id === loggedInUserId) {
      return showConfirmationPopup('🚫 You cannot buy your own listing!');
    }

    customConfirm(`Buy 1 barrel for ⚡${cheapest.price_per_unit}?`, async () => {
      await handleMarketBuy('/api/oil/market-buy');
    });
  } catch (error) {
    console.error('Error fetching market data:', error);
    showConfirmationPopup('❌ Failed to fetch listings.');
  }
}

async function prepareMarketSell() {
  try {
    const response = await fetch('/api/oil-market');
    const listings = await response.json();
    const loggedInUserId = localStorage.getItem('discordUserID');

    const buyOrders = listings.filter(l => l.type === 'purchase');
    if (buyOrders.length === 0) return showConfirmationPopup('❌ No buy listings available.');

    buyOrders.sort((a, b) => b.price_per_unit - a.price_per_unit);
    const highestBid = buyOrders[0];

    if (loggedInUserId && highestBid.seller_id === loggedInUserId) {
      return showConfirmationPopup('🚫 You cannot sell to your own bid!');
    }

    customConfirm(`Sell 1 barrel for ⚡${highestBid.price_per_unit}?`, async () => {
      await handleMarketBuy('/api/oil/market-sell');
    });
  } catch (error) {
    console.error('Error fetching market data:', error);
    showConfirmationPopup('❌ Failed to fetch listings.');
  }
}

async function showRobotOilMarket() {
  const oilChartCanvas = document.getElementById('oilChart');
  if (!oilChartCanvas) return console.error("No oilChart element found!");

  try {
    const response = await fetch('/api/oil-history');
    const history = await response.json();

    const labels = history.map(entry => entry.date);
    const prices = history.map(entry => entry.price);
    const ctx = oilChartCanvas.getContext('2d');
    const isUp = prices.length > 1 ? prices[prices.length - 1] >= prices[0] : true;
    const lineColor = isUp ? '#22c55e' : '#ef4444';
    const gradient = ctx.createLinearGradient(0, 0, 0, 300);
    gradient.addColorStop(0, isUp ? 'rgba(34, 197, 94, 0.35)' : 'rgba(239, 68, 68, 0.35)');
    gradient.addColorStop(1, 'rgba(30, 41, 59, 0.0)');

    if (window.oilChartInstance) window.oilChartInstance.destroy();

    window.oilChartInstance = new Chart(oilChartCanvas, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: 'Robot Oil Price',
          data: prices,
          borderColor: lineColor,
          backgroundColor: gradient,
          borderWidth: 2.5,
          pointRadius: 0,
          pointHoverRadius: 5,
          pointHitRadius: 12,
          tension: 0.35,
          fill: true
        }]
      },
      options: {
        responsive: true,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#0f172a',
            titleColor: '#e2e8f0',
            bodyColor: '#e2e8f0',
            displayColors: false,
            callbacks: {
              label: (context) => `⚡ ${context.parsed.y} / barrel`,
            },
          }
        },
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: '#94a3b8', maxTicksLimit: 6 }
          },
          y: {
            beginAtZero: false,
            grid: { color: 'rgba(148, 163, 184, 0.15)' },
            ticks: {
              color: '#94a3b8',
              callback: (value) => `⚡ ${value}`,
            }
          }
        }
      }
    });

    await loadOrderBook();
    showSection('robotOilSection');
  } catch (error) {
    console.error('Error loading oil history:', error);
  }
}

async function loadOrderBook() {
  try {
    const response = await fetch('/api/oil-market');
    const listings = await response.json();
    const loggedInUserId = localStorage.getItem('discordUserID');

    const sellOrders = listings.filter(l => l.type === 'sale').sort((a, b) => a.price_per_unit - b.price_per_unit);
    const buyOrders = listings.filter(l => l.type === 'purchase').sort((a, b) => b.price_per_unit - a.price_per_unit);

    const sellContainer = document.getElementById('sellOrders');
    const buyContainer = document.getElementById('buyOrders');
    sellContainer.innerHTML = '';
    buyContainer.innerHTML = '';

    const renderOrder = (listing, container) => {
      const div = document.createElement('div');
      div.className = 'listing-row';
      div.style.cssText = 'margin-bottom: 10px; padding: 8px; background: #3b4c5a; border-radius: 6px; display: flex; justify-content: space-between; align-items: center;';
      const sellerLabel = listing.seller_tag || listing.seller_id;
      div.innerHTML = `
        <span>🧑 <a href="https://discord.com/users/${listing.seller_id}" target="_blank" class="link">@${sellerLabel}</a></span>
        <span>🛢️ Qty: ${listing.quantity}</span>
        <span>⚡ ${listing.price_per_unit} / barrel</span>
      `;

      if (loggedInUserId && listing.seller_id === loggedInUserId) {
        const cancelButton = document.createElement('button');
        cancelButton.textContent = '❌';
        cancelButton.className = 'cancel-button';
        cancelButton.addEventListener('click', () => {
          customConfirm('Cancel this listing?', () => cancelOilListing(listing.listing_id, listing.type));
        });
        div.appendChild(cancelButton);
      }

      container.appendChild(div);
    };

    sellOrders.forEach(l => renderOrder(l, sellContainer));
    buyOrders.forEach(l => renderOrder(l, buyContainer));
  } catch (error) {
    console.error('Failed to load order book:', error);
  }
}

async function cancelOilListing(listingId, type) {
  const token = localStorage.getItem('token');
  if (!token) return alert('You must be logged in!');

  try {
    const response = await fetch('/api/oil/cancel', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ listing_id: listingId, type }),
    });

    const result = await response.json();
    if (response.ok) {
      showConfirmationPopup(`✅ ${result.message}`);
      await loadOrderBook();
    } else {
      showConfirmationPopup(`❌ Cancel failed: ${result.error}`);
    }
  } catch (error) {
    console.error('Error canceling listing:', error);
    showConfirmationPopup('❌ Failed to cancel listing.');
  }
}

function showOfferModal(type) {
  const modalOverlay = document.createElement("div");
  modalOverlay.className = "modal-overlay";

  const modalBox = document.createElement("div");
  modalBox.className = "modal-box";
  modalBox.innerHTML = `
    <h2>${type === 'sale' ? 'OFFER SALE' : 'OFFER PURCHASE'}</h2>
    <p>Enter quantity and price per barrel:</p>
    <input type="number" id="modalQuantity" placeholder="Quantity" style="margin:5px 0; width: 100%; padding: 5px;" min="1" />
    <input type="number" id="modalPrice" placeholder="Price per unit (⚡)" style="margin:5px 0; width: 100%; padding: 5px;" min="1" />
    <div style="margin-top: 10px;">
      <button id="confirmModal" class="confirm-button">Confirm</button>
      <button id="cancelModal" class="cancel-button">Cancel</button>
    </div>
  `;

  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  document.getElementById("confirmModal").addEventListener("click", async () => {
    const quantity = parseInt(document.getElementById("modalQuantity").value, 10);
    const price = parseInt(document.getElementById("modalPrice").value, 10);
    if (isNaN(quantity) || isNaN(price) || quantity <= 0 || price <= 0) {
      alert('⚠️ Please enter valid positive numbers.');
      return;
    }
    const endpoint = type === 'sale' ? '/api/oil/offer-sale' : '/api/oil/offer-buy';
    await submitOffer(endpoint, quantity, price);
    modalOverlay.remove();
  });

  document.getElementById("cancelModal").addEventListener("click", () => {
    modalOverlay.remove();
  });
}

async function submitOffer(url, quantity, price) {
  const token = localStorage.getItem("token");
  if (!token) return alert('You must be logged in!');

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ quantity, price_per_unit: price }),
    });

    const result = await response.json();
    if (response.ok) {
      showConfirmationPopup(`✅ ${result.message}`);
      fetchVoltBalance();
      await loadOrderBook();
    } else {
      showConfirmationPopup(`❌ Offer failed: ${result.error}`);
    }
  } catch (error) {
    console.error('Error submitting offer:', error);
    showConfirmationPopup('❌ Failed to create offer.');
  }
}


//
// SPECIAL RULES FOR LOGGED IN
//
function showRedeemModal(itemName) {
  const token = localStorage.getItem("token");
  if (!token) {
    alert('Please log in first!');
    return;
  }

  const existingModal = document.getElementById('redeemModal');
  if (existingModal) existingModal.remove();

  const modalOverlay = document.createElement('div');
  modalOverlay.className = 'modal-overlay';
  modalOverlay.id = 'redeemModal';

  const modalBox = document.createElement('div');
  modalBox.className = 'modal-box redeem-modal-box';
  modalBox.innerHTML = `
    <h2>ARE YOU SURE YOU WANT TO USE ${itemName}?</h2>
    <p style="margin-bottom: 8px;">Choose a linked wallet or paste another Solana wallet address:</p>
    <select id="redeemWalletSelect" class="redeem-wallet-input" style="margin-bottom: 10px;"></select>
    <div class="redeem-wallet-row">
      <textarea id="redeemWalletAddress" class="redeem-wallet-input" placeholder="Solana wallet address" rows="2" spellcheck="false" autocomplete="off" autocapitalize="off"></textarea>
      <button id="redeemWalletEdit" class="redeem-wallet-edit" type="button" aria-label="Edit wallet address" title="Edit wallet address">✎</button>
    </div>
    <div id="redeemWalletHint" class="redeem-wallet-hint" aria-live="polite"></div>
    <div class="modal-buttons">
      <button id="redeemConfirmButton" class="confirm-button">YES, USE IT</button>
      <button id="redeemCancelButton" class="cancel-button">CANCEL</button>
    </div>
  `;

  modalOverlay.appendChild(modalBox);
  document.body.appendChild(modalOverlay);

  const walletInput = document.getElementById('redeemWalletAddress');
  const walletSelect = document.getElementById('redeemWalletSelect');
  const walletHint = document.getElementById('redeemWalletHint');
  const walletEditButton = document.getElementById('redeemWalletEdit');
  const applyWalletValue = (value, hintText = '') => {
    if (!walletInput) return;
    walletInput.value = String(value || '').trim();
    walletInput.readOnly = Boolean(walletInput.value);
    walletInput.classList.toggle('is-readonly', walletInput.readOnly);
    if (walletHint) {
      walletHint.textContent = hintText || (walletInput.value ? 'Using selected wallet. Tap edit to override it.' : '');
    }
    if (walletEditButton) {
      walletEditButton.style.display = walletInput.value ? 'inline-flex' : 'none';
    }
  };
  if (walletEditButton) {
    walletEditButton.style.display = 'none';
    walletEditButton.addEventListener('click', () => {
      if (!walletInput) return;
      walletInput.readOnly = false;
      walletInput.classList.remove('is-readonly');
      walletInput.focus();
      walletInput.select();
      if (walletHint) {
        walletHint.textContent = 'Editing enabled. Double-check the address.';
      }
    });
  }
  if (walletInput) {
    walletInput.addEventListener('click', async () => {
      if (!walletInput.value || !walletInput.readOnly) return;
      try {
        await navigator.clipboard.writeText(walletInput.value);
        walletInput.select();
        if (walletHint) {
          walletHint.textContent = 'Copied wallet address to clipboard.';
        }
      } catch (error) {
        console.error('Error copying wallet address:', error);
      }
    });
  }
  if (walletSelect) {
    walletSelect.innerHTML = '<option value="">Custom wallet</option>';
    walletSelect.addEventListener('change', () => {
      const selectedWallet = walletSelect.value;
      applyWalletValue(
        selectedWallet,
        selectedWallet ? 'Auto-filled from your Robo-Check linked wallets.' : 'Enter any Solana wallet address you want to use.'
      );
      if (!selectedWallet && walletInput) {
        walletInput.focus();
      }
    });
  }
  const discordUserId = localStorage.getItem('discordUserID');
  if (discordUserId && walletInput) {
    fetch(`/api/holder/${discordUserId}`, {
      headers: getAuthHeaders(),
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((holder) => {
        const linkedWallets = Array.isArray(holder?.wallets) ? holder.wallets : [];
        if (walletSelect && linkedWallets.length) {
          linkedWallets.forEach((wallet) => {
            const option = document.createElement('option');
            const labelPrefix = wallet.isPrimary ? 'Primary' : 'Linked';
            option.value = wallet.walletAddress;
            option.textContent = `${labelPrefix}: ${wallet.walletAddress}`;
            walletSelect.appendChild(option);
          });
        }

        const preferredWallet = holder?.primaryWalletAddress || holder?.walletAddress || linkedWallets[0]?.walletAddress || '';
        if (preferredWallet && !walletInput.value) {
          if (walletSelect) walletSelect.value = preferredWallet;
          applyWalletValue(preferredWallet, linkedWallets.length > 1
            ? 'Primary wallet selected from your Robo-Check profile.'
            : 'Auto-filled from your Robo-Check holder profile.');
        }
      })
      .catch((error) => {
        console.error('Error auto-filling redeem wallet address:', error);
      });
  }

  const close = () => modalOverlay.remove();
  document.getElementById('redeemCancelButton').addEventListener('click', close);

  document.getElementById('redeemConfirmButton').addEventListener('click', async () => {
    const walletAddress = document.getElementById('redeemWalletAddress').value.trim();
    if (!walletAddress) {
      showConfirmationPopup('❌ Please paste your Solana wallet address.');
      return;
    }

    try {
      const response = await fetch('/api/redeem', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ itemName, walletAddress }),
      });
      const result = await response.json();
      if (response.ok) {
        showConfirmationPopup(`✅ ${result.message}`);
        await fetchInventory();
      } else {
        showConfirmationPopup(`❌ ${result.error || 'Failed to redeem item.'}`);
      }
    } catch (error) {
      console.error('Error redeeming item:', error);
      showConfirmationPopup('❌ Failed to redeem item.');
    } finally {
      close();
    }
  });
}

// Function to handle inventory click events dynamically
function handleInventoryClickEvents() {
  const token = localStorage.getItem("token"); // Check if user is logged in

  document.querySelectorAll(".inventory-item").forEach((itemElement) => {
    const itemName = itemElement.getAttribute("data-name");
    const isRedeemable = itemElement.getAttribute("data-redeemable") !== '0';

    // Remove all existing event listeners by cloning & replacing
    const clonedElement = itemElement.cloneNode(true);
    itemElement.parentNode.replaceChild(clonedElement, itemElement);

    if (token) {
      // ✅ LOGGED IN: Redeem flow
      clonedElement.addEventListener("click", () => {
        if (!isRedeemable) {
          showConfirmationPopup(`❌ "${itemName}" is not redeemable.`);
          return;
        }
        showRedeemModal(itemName);
      });
    } else {
      // 🚀 NOT LOGGED IN: Add click event to copy command & open Discord
      clonedElement.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(`%use "${itemName}"`);
          alert(
            `Copied to clipboard: %use "${itemName}"\n\nClick OK to go to Discord and use your item!`
          );
        } catch (err) {
          console.error("Clipboard copy failed:", err);
          alert("Failed to copy. Please copy manually.");
        }

        window.open(
          "https://discord.com/channels/1014872741846974514/1336779333641179146",
          "_blank"
        );
      });
    }
  });
}

// Call this function AFTER inventory is fetched and rendered
async function fetchInventory() {
  const token = localStorage.getItem("token");
  if (!token) {
    alert('Please log in first!');
    return;
  }

  try {
    currentInventoryRoutePath = '';
    const selfName = localStorage.getItem('username');
    currentProfileUserId = localStorage.getItem('discordUserID') || null;
    currentProfileUsername = selfName || currentProfileUserId;
    currentProfileRoutePath = selfName
      ? `username/${encodeURIComponent(selfName)}`
      : (currentProfileUserId ? encodeURIComponent(currentProfileUserId) : null);
    setInventoryHeader(selfName, true, currentProfileUserId);
    const response = await fetch('/api/inventory', {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error('Failed to fetch inventory');
    }

    const data = await response.json();
    const inventoryItems = document.getElementById('inventoryItems');
    inventoryItems.innerHTML = ''; // Clear existing content

    if (!data.length) {
      inventoryItems.innerHTML = '<p class="no-items">You have no items in your inventory.</p>';
      return;
    }

    data.forEach((item) => {
      const itemContainer = document.createElement('div');
      itemContainer.className = 'inventory-item raffle-item bg-content border border-accent rounded-lg p-3 my-2 shadow-md text-primary';
      itemContainer.setAttribute("data-name", item.name);
      itemContainer.setAttribute("data-redeemable", item.isRedeemable ? '1' : '0');

      // Item title
      const itemTitle = document.createElement('h3');
      itemTitle.className = 'font-bold text-highlight uppercase tracking-wide text-center';
      itemTitle.textContent = `${item.name} (Qty: ${item.quantity})`;
      itemContainer.appendChild(itemTitle);

      // Item description
      const descriptionSpan = document.createElement('p');
      descriptionSpan.className = 'text-body text-primary';
      descriptionSpan.innerHTML = item.description.replace(
        /\[([^\]]+)\]\(([^)]+)\)/g,
        '<a href="$2" target="_blank" class="link">$1</a>'
      );
      itemContainer.appendChild(descriptionSpan);

      inventoryItems.appendChild(itemContainer);
    });

    // 🔥 Re-attach event listeners dynamically after items are added
    handleInventoryClickEvents();
  } catch (error) {
    console.error('Error fetching inventory:', error);
    inventoryItems.innerHTML = '<p class="error-text text-red-500">Error loading inventory.</p>';
  }
}







  // ------------------------------
  // Back Buttons
  // ------------------------------
  document.querySelectorAll('.back-button').forEach((backButton) => {
    backButton.addEventListener('click', () => {
      showSection('landingPage');
    });
  });

  const viewSolariansButton = document.getElementById('viewSolariansButton');
  const closeSolariansButton = document.getElementById('closeSolariansButton');
  const downloadSolariansButton = document.getElementById('downloadSolariansButton');
  const solarianMosaic = document.getElementById('solarianMosaic');
  if (viewSolariansButton && solarianMosaic) {
    viewSolariansButton.addEventListener('click', () => {
      solarianMosaic.classList.remove('mosaic-hidden');
      renderSolarianMosaic(currentUserTokens);
    });
  }

  if (closeSolariansButton && solarianMosaic) {
    closeSolariansButton.addEventListener('click', () => {
      solarianMosaic.classList.add('mosaic-hidden');
    });
  }

  if (downloadSolariansButton) {
    downloadSolariansButton.addEventListener('click', () => {
      downloadSolarianGrid(currentUserTokens, downloadSolariansButton);
    });
  }

  if (solarianMosaic) {
    solarianMosaic.addEventListener('click', (event) => {
      if (event.target === solarianMosaic) {
        solarianMosaic.classList.add('mosaic-hidden');
      }
    });
  }

  window.addEventListener('resize', () => {
    if (!solarianMosaic || solarianMosaic.classList.contains('mosaic-hidden')) return;
    renderSolarianMosaic(currentUserTokens);
  });

  syncSectionFromHash();
});
