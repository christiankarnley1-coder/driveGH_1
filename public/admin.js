"use strict";

const $ = id => document.getElementById(id);

let token = sessionStorage.getItem("drivegh_admin_token") || "";
let admin = null;
let currentVehicle = null;

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

function toast(message) {
  const element = $("toast");
  element.textContent = message;
  element.classList.add("on");

  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    element.classList.remove("on");
  }, 3500);
}

function money(value) {
  return new Intl.NumberFormat("en-GH", {
    style: "currency",
    currency: "GHS",
    maximumFractionDigits: 0
  }).format(Number(value) || 0);
}

function imagesOf(value) {
  let images = value;

  if (typeof images === "string") {
    try {
      images = JSON.parse(images);
    } catch {
      return [];
    }
  }

  if (!Array.isArray(images)) return [];

  return images
    .map(image => typeof image === "string" ? image : image?.url)
    .filter(Boolean);
}

async function api(url, options = {}) {
  const headers = {
    Accept: "application/json",
    ...(token ? { Authorization: "Bearer " + token } : {}),
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...options.headers
  };

  const response = await fetch(url, {
    ...options,
    headers
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      data.error || `Request failed (${response.status})`
    );

    error.status = response.status;
    throw error;
  }

  return data;
}

function showLogin() {
  $("adminAuth").hidden = false;
  $("adminDashboard").hidden = true;
  $("adminLogout").hidden = true;
  $("adminWho").textContent = "";
}

function showDashboard() {
  $("adminAuth").hidden = true;
  $("adminDashboard").hidden = false;
  $("adminLogout").hidden = false;

  $("adminWho").textContent =
    `${admin.name} · ${admin.role.replace("_", " ")}`;

   loadUserDashboard();
}

async function login(event) {
  event.preventDefault();

  const button = $("adminLoginButton");
  const errorBox = $("adminLoginError");

  button.disabled = true;
  button.textContent = "Signing in...";
  errorBox.textContent = "";

  try {
    const result = await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({
        email: $("adminEmail").value.trim(),
        password: $("adminPassword").value
      })
    });

    token = result.token;
    sessionStorage.setItem("drivegh_admin_token", token);

    $("adminPassword").value = "";

    await loadProfile();
    toast("Administrator login successful.");

  } catch (error) {
    token = "";
    sessionStorage.removeItem("drivegh_admin_token");
    errorBox.textContent = error.message;

  } finally {
    button.disabled = false;
    button.textContent = "Sign in";
  }
}

async function loadProfile() {
  const result = await api("/api/admin/me");

  admin = result.admin;

  showDashboard();
  await refreshDashboard();
}

function logout() {
  token = "";
  admin = null;
  currentVehicle = null;

  sessionStorage.removeItem("drivegh_admin_token");

  $("adminPassword").value = "";
  $("adminLoginError").textContent = "";
  $("vehicleInspection").hidden = true;

  showLogin();
  toast("You have been logged out.");
}


// ==========================================
// DASHBOARD STATISTICS
// ==========================================

async function loadSummary() {
  const summary = await api("/api/admin/vehicles/summary");

  $("statTotal").textContent = summary.total;
  $("statPending").textContent = summary.pending;
  $("statApproved").textContent = summary.approved;
  $("statRejected").textContent = summary.rejected;
  $("statRemoved").textContent = summary.removed;
}


// ==========================================
// VEHICLE QUEUE
// ==========================================

function renderQueue(vehicles) {
  if (!vehicles.length) {
    $("vehicleQueue").innerHTML =
      '<p class="mute">No vehicles found in this queue.</p>';
    return;
  }

  $("vehicleQueue").innerHTML = vehicles.map(vehicle => {
    const images = imagesOf(vehicle.images);
    const image = images[0]
      ? `<img src="${esc(images[0])}" alt="Vehicle photo">`
      : '<div class="th"></div>';

    return `
      <div class="row admin-vehicle-row">
        ${image}

        <div class="g">
          <b>${esc(vehicle.name)} ${esc(vehicle.year)}</b>

          <div class="mute">
            ${money(vehicle.price)}
            · ${esc(vehicle.location)}
          </div>

          <div class="mute">
            Seller: ${esc(vehicle.seller_business || vehicle.seller_name || "Unknown")}
          </div>

          <div class="mute">
            Moderation: ${esc(vehicle.moderation_status)}
          </div>
        </div>

        <button
          type="button"
          class="btn ghost sm"
          data-inspect="${Number(vehicle.id)}">
          Inspect
        </button>
      </div>
    `;
  }).join("");
}

async function loadVehicles() {
  const status = $("moderationFilter").value;

  $("vehicleQueue").innerHTML =
    '<p class="mute">Loading vehicles...</p>';

  const result = await api(
    `/api/admin/vehicles?status=${encodeURIComponent(status)}&limit=50&offset=0`
  );

  renderQueue(result.vehicles);
}

async function refreshDashboard() {
  try {
    await Promise.all([
      loadSummary(),
      loadVehicles()
    ]);
  } catch (error) {
    toast(error.message);

    if (error.status === 401 || error.status === 403) {
      logout();
    }
  }
}


// ==========================================
// VEHICLE INSPECTION
// ==========================================

function renderVehicle(vehicle) {
  const images = imagesOf(vehicle.images);

  const gallery = images.length
    ? images.map(image => `
        <img src="${esc(image)}" alt="Vehicle photograph">
      `).join("")
    : '<p class="mute">No vehicle photos supplied.</p>';

  $("vehicleDetails").innerHTML = `
    <div class="admin-detail-grid">

      <div>
        <h3>${esc(vehicle.name)} ${esc(vehicle.year)}</h3>

        <div class="admin-gallery">
          ${gallery}
        </div>

        <p><b>Price:</b> ${money(vehicle.price)}</p>
        <p><b>Mileage:</b> ${Number(vehicle.km).toLocaleString()} km</p>
        <p><b>Location:</b> ${esc(vehicle.location)}</p>
        <p><b>Condition:</b> ${esc(vehicle.car_condition)}</p>
        <p><b>Vehicle type:</b> ${esc(vehicle.car_type)}</p>
        <p><b>Transmission:</b> ${esc(vehicle.transmission)}</p>
        <p><b>Availability:</b> ${esc(vehicle.status)}</p>
        <p><b>Moderation:</b> ${esc(vehicle.moderation_status)}</p>

        <p><b>Description:</b><br>
          ${esc(vehicle.description || "No description supplied.")}
        </p>
      </div>

      <div>
        <h3>Seller information</h3>

        <p><b>Name:</b> ${esc(vehicle.seller_name || "Unknown")}</p>
        <p><b>Business:</b> ${esc(vehicle.seller_business || "Not supplied")}</p>
        <p><b>Email:</b> ${esc(vehicle.seller_email || "Not supplied")}</p>
        <p><b>Phone:</b> ${esc(vehicle.seller_phone || "Not supplied")}</p>
        <p><b>Account status:</b> ${esc(vehicle.seller_account_status || "Not available")}</p>

        <p><b>Previous moderation reason:</b><br>
          ${esc(vehicle.moderation_reason || "None")}
        </p>

        <p><b>Views:</b> ${Number(vehicle.views) || 0}</p>
      </div>

    </div>
  `;

  const canRemove = ["super_admin", "admin"].includes(admin.role);
  const pending = vehicle.moderation_status === "pending";
  const alreadyRemoved = vehicle.moderation_status === "removed";

  $("moderationActions").hidden = alreadyRemoved;

  $("approveVehicle").hidden = !pending;
  $("rejectVehicle").hidden = !pending;
  $("removeVehicle").hidden = !canRemove || alreadyRemoved;

  $("moderationReason").value = "";
  $("moderationError").textContent = "";
}

async function inspectVehicle(id) {
  try {
    const result = await api(`/api/admin/vehicles/${id}`);

    currentVehicle = result.vehicle;

    renderVehicle(currentVehicle);

    $("vehicleInspection").hidden = false;

    $("vehicleInspection").scrollIntoView({
      behavior: "smooth",
      block: "start"
    });

  } catch (error) {
    toast(error.message);
  }
}


// ==========================================
// MODERATION ACTIONS
// ==========================================

async function moderateVehicle(action) {
  if (!currentVehicle) return;

  const reason = $("moderationReason").value.trim();
  const errorBox = $("moderationError");

  errorBox.textContent = "";

  if (
    (action === "reject" || action === "remove") &&
    reason.length < 5
  ) {
    errorBox.textContent =
      "Please enter a reason of at least 5 characters.";
    return;
  }

  if (reason.length > 500) {
    errorBox.textContent =
      "Reason cannot exceed 500 characters.";
    return;
  }

  const labels = {
    approve: "approve this vehicle",
    reject: "reject this vehicle",
    remove: "remove this listing"
  };

  if (!confirm(`Are you sure you want to ${labels[action]}?`)) {
    return;
  }

  const buttons = [
    $("approveVehicle"),
    $("rejectVehicle"),
    $("removeVehicle")
  ];

  buttons.forEach(button => {
    button.disabled = true;
  });

  try {
    const result = await api(
      `/api/admin/vehicles/${currentVehicle.id}/${action}`,
      {
        method: "POST",
        body: JSON.stringify({ reason })
      }
    );

    toast(result.message);

    currentVehicle = null;
    $("vehicleInspection").hidden = true;

    await refreshDashboard();

  } catch (error) {
    errorBox.textContent = error.message;

  } finally {
    buttons.forEach(button => {
      button.disabled = false;
    });
  }
}


// ==========================================
// EVENT LISTENERS
// ==========================================

$("adminLoginForm").addEventListener("submit", login);

$("adminLogout").addEventListener("click", logout);

$("refreshVehicles").addEventListener("click", refreshDashboard);

$("moderationFilter").addEventListener("change", () => {
  loadVehicles().catch(error => toast(error.message));
});

$("closeInspection").addEventListener("click", () => {
  currentVehicle = null;
  $("vehicleInspection").hidden = true;
});

$("vehicleQueue").addEventListener("click", event => {
  const button = event.target.closest("[data-inspect]");

  if (button) {
    inspectVehicle(Number(button.dataset.inspect));
  }
});

$("approveVehicle").addEventListener("click", () => {
  moderateVehicle("approve");
});

$("rejectVehicle").addEventListener("click", () => {
  moderateVehicle("reject");
});

$("removeVehicle").addEventListener("click", () => {
  moderateVehicle("remove");
});


// ==========================================
// RESTORE SESSION
// ==========================================

async function initializeAdmin() {
  if (!token) {
    showLogin();
    return;
  }

  try {
    await loadProfile();
  } catch (error) {
    token = "";
    sessionStorage.removeItem("drivegh_admin_token");

    showLogin();

    $("adminLoginError").textContent =
      "Your session has expired. Please sign in again.";
  }
}

initializeAdmin();

// ==========================================
// BUYER AND SELLER MANAGEMENT
// ==========================================

let currentUser = null;


// ACCOUNT STATISTICS
async function loadUserSummary() {
  const summary = await api("/api/admin/users/summary");

  $("userTotal").textContent = summary.total;
  $("buyerTotal").textContent = summary.buyers.total;
  $("sellerTotal").textContent = summary.sellers.total;

  $("userSuspended").textContent =
    summary.buyers.suspended + summary.sellers.suspended;

  $("userBanned").textContent =
    summary.buyers.banned + summary.sellers.banned;
}


// LOAD USER DASHBOARD
async function loadUserDashboard() {
  try {
    await Promise.all([
      loadUserSummary(),
      loadUsers()
    ]);
  } catch (error) {
    toast(error.message);

    if (error.status === 401 || error.status === 403) {
      logout();
    }
  }
}


// LOAD BUYERS OR SELLERS
async function loadUsers() {
  const type = $("userTypeFilter").value;
  const status = $("userStatusFilter").value;
  const search = $("userSearch").value.trim();

  $("userQueue").innerHTML =
    '<p class="mute">Loading accounts...</p>';

  const query = new URLSearchParams({
    type,
    status,
    q: search,
    limit: "50",
    offset: "0"
  });

  const result = await api(
    `/api/admin/users?${query.toString()}`
  );

  renderUsers(result.users, result.pagination);
}


// DISPLAY USER DIRECTORY
function renderUsers(users, pagination) {
  if (!users.length) {
    $("userQueue").innerHTML =
      '<p class="mute">No accounts match your search.</p>';
    return;
  }

  $("userQueue").innerHTML = `
    <p class="mute">
      Showing ${pagination.returned} of ${pagination.total} accounts.
    </p>

    ${users.map(user => `
      <div class="row admin-user-row">

        <div class="g">
          <b>${esc(user.name)}</b>

          <div class="mute">${esc(user.email)}</div>

          <div class="mute">
            ${esc(user.business || user.phone || "")}
          </div>

          <div class="mute">
            Account status: ${esc(user.account_status)}
          </div>

          ${user.suspension_reason ? `
            <div class="mute">
              Reason: ${esc(user.suspension_reason)}
            </div>
          ` : ""}
        </div>

        <button
          type="button"
          class="btn ghost sm"
          data-user-inspect="${Number(user.id)}">
          Inspect
        </button>

      </div>
    `).join("")}
  `;
}


// INSPECT ACCOUNT
async function inspectUser(id) {
  const type = $("userTypeFilter").value;

  try {
    const [accountResult, historyResult] = await Promise.all([
      api(`/api/admin/users/${type}/${id}`),
      api(`/api/admin/users/${type}/${id}/history`)
    ]);

    currentUser = {
      ...accountResult.user,
      type
    };

    renderUserDetails(currentUser);
    renderUserHistory(historyResult.history);

    $("userInspection").hidden = false;

    $("userInspection").scrollIntoView({
      behavior: "smooth",
      block: "start"
    });

  } catch (error) {
    toast(error.message);
  }
}


// DISPLAY ACCOUNT DETAILS
function renderUserDetails(user) {
  $("userDetails").innerHTML = `
    <div class="admin-detail-grid">

      <div>
        <h3>${esc(user.name)}</h3>

        <p><b>Account ID:</b> ${Number(user.id)}</p>
        <p><b>Account type:</b> ${esc(user.type)}</p>
        <p><b>Email:</b> ${esc(user.email)}</p>
        <p><b>Phone:</b> ${esc(user.phone)}</p>

        ${user.business !== undefined ? `
          <p><b>Business:</b> ${esc(user.business || "Not supplied")}</p>
        ` : ""}

        ${user.bio !== undefined ? `
          <p><b>Bio:</b> ${esc(user.bio || "Not supplied")}</p>
        ` : ""}
      </div>

      <div>
        <h3>Account Status</h3>

        <p><b>Status:</b> ${esc(user.account_status)}</p>

        <p><b>Suspension reason:</b><br>
          ${esc(user.suspension_reason || "None")}
        </p>

        <p><b>Suspended at:</b>
          ${user.suspended_at
            ? esc(new Date(user.suspended_at).toLocaleString())
            : "Not applicable"}
        </p>

        <p><b>Suspension expires:</b>
          ${user.suspended_until
            ? esc(new Date(user.suspended_until).toLocaleString())
            : "No expiry"}
        </p>
      </div>

    </div>
  `;

  const canManage = ["super_admin", "admin"].includes(admin.role);
  const status = user.account_status;

  $("userActions").hidden = !canManage;

  $("suspendUser").hidden = !canManage || status !== "active";
  $("banUser").hidden = !canManage || status === "banned";
  $("reinstateUser").hidden = !canManage || status === "active";

  $("userActionReason").value = "";
  $("suspensionExpiry").value = "";
  $("userActionError").textContent = "";
}


// DISPLAY ACCOUNT HISTORY
function renderUserHistory(history) {
  if (!history.length) {
    $("userAuditHistory").innerHTML =
      '<p class="mute">No administrative history found.</p>';
    return;
  }

  $("userAuditHistory").innerHTML = history.map(record => `
    <div class="admin-history-item">

      <b>${esc(record.action)}</b>

      <p>${esc(record.reason || "No reason recorded.")}</p>

      <div class="mute">
        Administrator ID: ${Number(record.admin_id)}
        · ${esc(new Date(record.created_at).toLocaleString())}
      </div>

    </div>
  `).join("");
}


// EXECUTE ACCOUNT ACTION
async function performUserAction(action) {
  if (!currentUser) return;

  const reason = $("userActionReason").value.trim();
  const errorBox = $("userActionError");

  errorBox.textContent = "";

  if (reason.length < 5 || reason.length > 500) {
    errorBox.textContent =
      "Enter a reason between 5 and 500 characters.";
    return;
  }

  const body = { reason };

  if (action === "suspend") {
    const expiryInput = $("suspensionExpiry").value;

    if (!expiryInput) {
      errorBox.textContent =
        "Select a suspension expiry date and time.";
      return;
    }

    const expiry = new Date(expiryInput);

    if (
      !Number.isFinite(expiry.getTime()) ||
      expiry.getTime() <= Date.now()
    ) {
      errorBox.textContent =
        "Suspension expiry must be in the future.";
      return;
    }

    body.suspended_until = expiry.toISOString();
  }

  const messages = {
    suspend: "temporarily suspend this account",
    ban: "permanently ban this account",
    reinstate: "reinstate this account"
  };

  if (!confirm(`Are you sure you want to ${messages[action]}?`)) {
    return;
  }

  const buttons = [
    $("suspendUser"),
    $("banUser"),
    $("reinstateUser")
  ];

  buttons.forEach(button => {
    button.disabled = true;
  });

  try {
    const result = await api(
      `/api/admin/users/${currentUser.type}/${currentUser.id}/${action}`,
      {
        method: "POST",
        body: JSON.stringify(body)
      }
    );

    toast(result.message);

    $("userInspection").hidden = true;
    currentUser = null;

    await loadUserDashboard();

  } catch (error) {
    errorBox.textContent = error.message;

  } finally {
    buttons.forEach(button => {
      button.disabled = false;
    });
  }
}


// USER MANAGEMENT EVENT LISTENERS
$("refreshUsers").addEventListener("click", loadUserDashboard);

$("searchUsers").addEventListener("click", loadUsers);

$("userTypeFilter").addEventListener("change", loadUsers);

$("userStatusFilter").addEventListener("change", loadUsers);

$("userSearch").addEventListener("keydown", event => {
  if (event.key === "Enter") {
    event.preventDefault();
    loadUsers();
  }
});

$("userQueue").addEventListener("click", event => {
  const button = event.target.closest("[data-user-inspect]");

  if (button) {
    inspectUser(Number(button.dataset.userInspect));
  }
});

$("closeUserInspection").addEventListener("click", () => {
  currentUser = null;
  $("userInspection").hidden = true;
});

$("suspendUser").addEventListener("click", () => {
  performUserAction("suspend");
});

$("banUser").addEventListener("click", () => {
  performUserAction("ban");
});

$("reinstateUser").addEventListener("click", () => {
  performUserAction("reinstate");
});