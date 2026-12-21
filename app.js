const API_URL = "https://data.cityofnewyork.us/resource/43nn-pn8j.json";
// The API returns 1000 rows unless asked for more.
const ROW_LIMIT = 5000;
// "Search this area" only works once the visible map is about this small: roughly zoom 16
// on a phone or laptop. Any bigger and a search returns too many restaurants to be useful.
const MAX_SEARCH_AREA_KM2 = 2.5;

// center of the map
const center = [40.712, -74.006];

// Create the full-screen map, with zoom buttons at the bottom right, clear of the panels
const map = L.map('map-view', {zoomControl: false, maxZoom: 19}).setView(center, 11);
L.control.zoom({position: 'bottomright'}).addTo(map);
let markers = [];

// Base map: OpenFreeMap's quiet "Positron" style, so the restaurant pins stand out.
// It needs MapLibre and WebGL; without them, fall back to the standard OpenStreetMap tiles.
function canDrawVectorMap() {
    if (!window.maplibregl || !L.maplibreGL) {
        return false;
    }
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
}

if (canDrawVectorMap()) {
    // The style supplies its own credit line (OpenFreeMap, OpenMapTiles, OpenStreetMap).
    L.maplibreGL({style: 'https://tiles.openfreemap.org/styles/positron'}).addTo(map);
} else {
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);
}

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// Quote a value for use inside a SoQL string literal.
function soqlString(value) {
    return "'" + String(value).replace(/'/g, "''") + "'";
}

function showStatus(message) {
    const status = document.getElementById("status");
    status.textContent = message || "";
    status.classList.toggle('d-none', !message);
}

async function queryInspections(where, order) {
    const params = new URLSearchParams({
        $where: where,
        $order: order,
        $limit: ROW_LIMIT
    });
    const response = await fetch(`${API_URL}?${params}`);
    if (!response.ok) {
        throw new Error(`The inspection data service returned ${response.status}.`);
    }
    return response.json();
}


// Map pins are round grade badges with a white ring and a small pointer, styled in styles.css.
// Dark red means the latest inspection found pests; light green means it didn't.
// grade is "A", "B", "C" or null; with no grade the badge shows a small dot.
function pinIcon(hasPestViolation, grade) {
    const label = grade
        ? `<span class="grade-pin-letter">${grade}</span>`
        : `<span class="grade-pin-dot"></span>`;
    return L.divIcon({
        className: "grade-pin-icon",
        html: `<div class="grade-pin ${hasPestViolation ? "grade-pin-pest" : "grade-pin-clean"}">
            <span class="grade-pin-tail"></span>
            <span class="grade-pin-head">${label}</span>
        </div>`,
        iconSize: [30, 38],
        iconAnchor: [15, 37],
        popupAnchor: [0, -34]
    });
}

const iconCache = new Map();
function iconFor(restaurant) {
    const key = `${restaurant.hasPestViolation}-${restaurant.currentGrade}`;
    if (!iconCache.has(key)) {
        iconCache.set(key, pinIcon(restaurant.hasPestViolation, restaurant.currentGrade));
    }
    return iconCache.get(key);
}

function gradeLabel(restaurant) {
    return restaurant.currentGrade ? `Grade ${restaurant.currentGrade}` : "No grade";
}

function hasLocation(restaurant) {
    const lat = parseFloat(restaurant.latitude);
    const lon = parseFloat(restaurant.longitude);
    return Number.isFinite(lat) && Number.isFinite(lon) && lat !== 0 && lon !== 0;
}

// The pin whose inspections are open is enlarged and drawn above the others.
let selectedMarker = null;

function selectMarker(camis) {
    if (selectedMarker) {
        selectedMarker.getElement()?.classList.remove("is-selected");
        selectedMarker.setZIndexOffset(0);
    }
    selectedMarker = markers.find(marker => marker.camis === camis) || null;
    if (selectedMarker) {
        selectedMarker.getElement()?.classList.add("is-selected");
        selectedMarker.setZIndexOffset(900); // above other pins, below the location dot
    }
}

// fitMap: zoom the map to the results. Area searches pass false, since the user chose the view.
function addMarkers(restaurants, fitMap = true) {
    markers.forEach(marker => map.removeLayer(marker));
    markers = [];
    selectedMarker = null;

    const located = restaurants.filter(hasLocation);
    located.forEach(restaurant => {
        const popupContent = document.createElement("div");
        const name = document.createElement("b");
        name.textContent = restaurant.dba;
        const grade = document.createElement("div");
        grade.textContent = gradeLabel(restaurant);
        popupContent.append(name, grade);

        const marker = L.marker([restaurant.latitude, restaurant.longitude], {
            icon: iconFor(restaurant),
            title: `${restaurant.dba}: ${gradeLabel(restaurant)}`
        });
        // Tapping a pin labels it with a popup and loads its inspections straight away.
        // keepPinVisible moves the map instead of Leaflet's popup auto-pan, which ignores the panels.
        marker.camis = restaurant.camis;
        marker.addTo(map).bindPopup(popupContent, {autoPan: false});
        marker.on("click", () => {
            showViolations(restaurant.camis, restaurant.dba);
            keepPinVisible(marker.getLatLng());
        });
        markers.push(marker);
    });

    if (fitMap && located.length > 0) {
        fitResults(located.map(r => [r.latitude, r.longitude]));
    }
}

function fillRestaurantsTable(restaurants) {
    const tableBody = document.querySelector("#restaurants-table-body");
    tableBody.innerHTML = "";
    restaurants.forEach(restaurant => {
        const row = document.createElement("tr");
        row.className = `restaurant-row ${restaurant.hasPestViolation ? "row-pest" : "row-clean"}`;
        // The whole row opens the restaurant's inspections, by click, tap, Enter or Space.
        row.tabIndex = 0;
        row.setAttribute("aria-label", `${restaurant.dba}, ${gradeLabel(restaurant)}. Show inspections`);
        row.addEventListener("click", () => showViolations(restaurant.camis, restaurant.dba));
        row.addEventListener("keydown", event => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                showViolations(restaurant.camis, restaurant.dba);
            }
        });
        row.innerHTML = `
            <td>
                <div class="restaurant-name-cell">${escapeHtml(restaurant.dba)}</div>
                <div class="restaurant-address">${escapeHtml(restaurant.building)} ${escapeHtml(restaurant.street)}, ${escapeHtml(restaurant.boro)} ${escapeHtml(restaurant.zipcode)}</div>
            </td>
            <td class="grade-cell">${escapeHtml(restaurant.currentGrade || "–")}</td>`;
        tableBody.append(row);
    });
}

function isPest(description) {
    const text = (description || "").toLowerCase();
    return ['rats', 'roaches', 'mice'].some(pest => text.includes(pest));
}

// Rows come one per violation. Group them into inspections, keeping the newest-first order.
function groupByInspection(rows) {
    const inspections = new Map();
    rows.forEach(row => {
        const key = `${row.inspection_date}|${row.inspection_type}`;
        if (!inspections.has(key)) {
            inspections.set(key, {
                date: row.inspection_date || "",
                type: row.inspection_type,
                grade: null,
                violations: []
            });
        }
        const inspection = inspections.get(key);
        if (['A', 'B', 'C'].includes(row.grade)) {
            inspection.grade = row.grade;
        }
        if (row.violation_description) {
            inspection.violations.push(row.violation_description);
        }
    });
    return Array.from(inspections.values());
}

function formatInspectionDate(isoDate) {
    const [year, month, day] = isoDate.slice(0, 10).split("-").map(Number);
    if (!year || year === 1900) {
        return "Not yet inspected";
    }
    return new Date(year, month - 1, day).toLocaleDateString("en-US", {
        month: "short", day: "numeric", year: "numeric"
    });
}

function renderInspection(inspection) {
    // 1900-01-01 is the dataset's placeholder for a restaurant with no inspection yet.
    if (inspection.date.startsWith("1900-01-01")) {
        return `<section class="inspection">
            <header class="inspection-header">
                <div class="inspection-date">Not yet inspected</div>
            </header>
        </section>`;
    }
    const count = inspection.violations.length;
    const countLabel = count === 0 ? "No violations" : count === 1 ? "1 violation" : `${count} violations`;
    const hasPest = inspection.violations.some(isPest);
    const badges = [
        hasPest ? `<span class="badge-pest">Pests</span>` : "",
        inspection.grade ? `<span class="badge-grade">Grade ${escapeHtml(inspection.grade)}</span>` : ""
    ].join("");
    const items = count === 0
        ? `<li class="violation-none">No violations recorded.</li>`
        : inspection.violations.map(text =>
            `<li${isPest(text) ? " class='violation-pest'" : ""}>${escapeHtml(text)}</li>`).join("");

    return `<section class="inspection">
        <header class="inspection-header">
            <div>
                <div class="inspection-date">${escapeHtml(formatInspectionDate(inspection.date))}</div>
                <div class="inspection-meta">${escapeHtml(inspection.type || "Inspection")} · ${countLabel}</div>
            </div>
            <div class="inspection-badges">${badges}</div>
        </header>
        <ul class="violation-list">${items}</ul>
    </section>`;
}

// Counts requests so a slow response for an earlier tap can't replace a later one.
let latestDetailsRequest = 0;

function openDetails(restaurantName) {
    document.getElementById("restaurant-name").innerHTML = `<h2>${escapeHtml(restaurantName)}</h2>`;
    document.getElementById("inspection-list").innerHTML = `<p class="inspection-loading">Loading inspections…</p>`;
    document.getElementById("overlay").classList.add("showing-details");
    document.getElementById("restaurant-details").classList.remove("d-none");
    document.getElementById("violations").scrollTop = 0;
    updateAreaSearchButton();
}

function closeDetails() {
    latestDetailsRequest++;
    document.getElementById("restaurant-details").classList.add("d-none");
    document.getElementById("overlay").classList.remove("showing-details");
    map.closePopup();
    selectMarker(null);
    updateAreaSearchButton();
}

async function showViolations(camis, restaurantName) {
    const request = ++latestDetailsRequest;
    openDetails(restaurantName);
    selectMarker(camis);

    let rows;
    try {
        rows = await queryInspections(`camis = ${soqlString(camis)}`, "inspection_date DESC");
    } catch (err) {
        if (request === latestDetailsRequest) {
            document.getElementById("inspection-list").innerHTML =
                `<p class="inspection-empty">Could not load inspections: ${escapeHtml(err.message)}</p>`;
        }
        return;
    }
    if (request !== latestDetailsRequest) {
        return;
    }

    const list = document.getElementById("inspection-list");
    if (rows.length === 0) {
        list.innerHTML = `<p class="inspection-empty">No inspections found.</p>`;
    } else {
        list.innerHTML = groupByInspection(rows).map(renderInspection).join('');
    }
}

function isPhoneLayout() {
    return window.matchMedia("(max-width: 767px)").matches;
}

// How much of the map's edges the floating panels cover, as Leaflet padding.
function panelPadding() {
    if (isPhoneLayout()) {
        // Search card across the top, list or inspections sheet along the bottom.
        const controlsBottom = document.querySelector(".controls").getBoundingClientRect().bottom;
        const sheet = [...document.querySelectorAll(".side-panel")].find(panel => panel.offsetParent !== null);
        const sheetTop = sheet ? sheet.getBoundingClientRect().top : window.innerHeight;
        return {topLeft: [30, controlsBottom + 30], bottomRight: [30, window.innerHeight - sheetTop + 30]};
    }
    // Column of panels down the left side.
    const overlayRight = document.getElementById("overlay").getBoundingClientRect().right;
    return {topLeft: [overlayRight + 40, 40], bottomRight: [70, 40]};
}

// Zoom to the results, in the part of the map the panels don't cover.
function fitResults(bounds) {
    const padding = panelPadding();
    map.fitBounds(bounds, {paddingTopLeft: padding.topLeft, paddingBottomRight: padding.bottomRight, maxZoom: 17});
}

// Pan the map so a tapped pin, and its name popup, aren't hidden behind the panels.
function keepPinVisible(latlng) {
    const padding = panelPadding();
    if (isPhoneLayout()) {
        // The sheet already shows the name in large type, and the strip of map above it
        // is too short for a popup, so drop the popup and keep just the pin in view.
        map.closePopup();
        map.panInside(latlng, {
            paddingTopLeft: [30, padding.topLeft[1] - 10 + 45],
            paddingBottomRight: [30, padding.bottomRight[1] - 10]
        });
        return;
    }
    const size = map.getSize();
    const freeWidth = size.x - padding.topLeft[0] - padding.bottomRight[0];
    // The popup reaches about 110px either side of the pin and 90px above it.
    const side = Math.max(0, Math.min(110, (freeWidth - 40) / 2));
    map.panInside(latlng, {
        paddingTopLeft: [padding.topLeft[0] + side, padding.topLeft[1] + 90],
        paddingBottomRight: [padding.bottomRight[0] + side, padding.bottomRight[1]]
    });
}

document.getElementById("close-details").addEventListener("click", closeDetails);
document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !document.getElementById("restaurant-details").classList.contains("d-none")) {
        closeDetails();
    }
});

function showRestaurants(rows, fitMap = true) {
    // Rows come newest first, so the first row seen for each restaurant is its latest inspection.
    // Inspection dates of 1900-01-01 mark restaurants that have not been inspected yet.
    const byCamis = new Map();
    rows.forEach(row => {
        if (!byCamis.has(row.camis) && (row.inspection_date || "").slice(0, 10) !== '1900-01-01') {
            byCamis.set(row.camis, row);
        }
    });

    // A restaurant is flagged only if its latest inspection found pests. One inspection has
    // a row per violation, all with the same date, so check every row from that date.
    byCamis.forEach(restaurant => { restaurant.hasPestViolation = false; });
    rows.forEach(row => {
        const restaurant = byCamis.get(row.camis);
        if (restaurant && row.inspection_date === restaurant.inspection_date && isPest(row.violation_description)) {
            restaurant.hasPestViolation = true;
        }
    });

    // The current grade is the one from the newest inspection that gave a grade. Many
    // inspections give none. N, P and Z mean not yet graded or grade pending.
    const gradedCamis = new Set();
    byCamis.forEach(restaurant => { restaurant.currentGrade = null; });
    rows.forEach(row => {
        const restaurant = byCamis.get(row.camis);
        if (restaurant && row.grade && !gradedCamis.has(row.camis)) {
            gradedCamis.add(row.camis);
            restaurant.currentGrade = ['A', 'B', 'C'].includes(row.grade) ? row.grade : null;
        }
    });
    const restaurants = Array.from(byCamis.values());

    addMarkers(restaurants, fitMap);
    fillRestaurantsTable(restaurants);

    if (restaurants.length === 0) {
        showStatus("No restaurants found.");
    } else if (rows.length >= ROW_LIMIT) {
        showStatus("Too many results: some restaurants may be missing. Try a more specific name or a smaller area.");
    } else {
        showStatus("");
    }
}

async function search(where, fitMap = true) {
    closeDetails();
    showStatus("Searching…");
    try {
        showRestaurants(await queryInspections(where, "inspection_date DESC"), fitMap);
    } catch (err) {
        showStatus(`Search failed: ${err.message}`);
    }
}

function boxWhere(south, west, north, east) {
    return `latitude > ${south} and latitude < ${north} and longitude > ${west} and longitude < ${east}`;
}

// Find restaurants whose name contains the typed text, ignoring case.
function searchByName() {
    // % is the SoQL wildcard, so drop any the user typed.
    const name = document.getElementById("restaurant-search").value.replace(/%/g, "").trim();
    if (!name) {
        showStatus("Enter a restaurant name to search.");
        return;
    }
    search(`upper(dba) like ${soqlString("%" + name.toUpperCase() + "%")}`);
}

document.getElementById("submit").addEventListener("click", searchByName);
document.getElementById("restaurant-search").addEventListener("keydown", event => {
    if (event.key === "Enter") {
        searchByName();
    }
});

// Mark which of the Map and List buttons is selected.
function setActiveViewButton(activeId) {
    ["toggle-map-view", "toggle-list-view"].forEach(id => {
        const button = document.getElementById(id);
        button.classList.toggle('active', id === activeId);
        button.setAttribute('aria-pressed', String(id === activeId));
    });
    updateAreaSearchButton();
}

// The map is always on screen; List shows the list panel over it and Map hides it.
document.getElementById("toggle-map-view").addEventListener("click", () => {
    document.getElementById("list-view").classList.add('d-none');
    setActiveViewButton("toggle-map-view");
});

document.getElementById("toggle-list-view").addEventListener("click", () => {
    document.getElementById("list-view").classList.remove('d-none');
    setActiveViewButton("toggle-list-view");
});

// The user's position: a blue dot with a white ring, inside a light blue circle showing
// how accurate the position is. Both ignore taps, so pins underneath stay tappable.
let userLocationDot = null;
let userAccuracyCircle = null;

function showUserLocation(latlng, accuracyMeters) {
    if (!userLocationDot) {
        userAccuracyCircle = L.circle(latlng, {
            radius: accuracyMeters || 0,
            interactive: false,
            stroke: true,
            color: "#0a84ff",
            weight: 1,
            opacity: 0.35,
            fillColor: "#0a84ff",
            fillOpacity: 0.12
        }).addTo(map);
        userLocationDot = L.marker(latlng, {
            icon: L.divIcon({
                className: "user-location",
                html: '<span class="user-location-pulse"></span><span class="user-location-dot"></span>',
                iconSize: [22, 22],
                iconAnchor: [11, 11]
            }),
            interactive: false,
            keyboard: false,
            zIndexOffset: 1000, // drawn above the restaurant pins
            title: "Your location"
        }).addTo(map);
    } else {
        userLocationDot.setLatLng(latlng);
        userAccuracyCircle.setLatLng(latlng).setRadius(accuracyMeters || 0);
    }
}

// Plain-language help for each way getting the location can fail.
function locationErrorMessage(err) {
    if (err.code === err.PERMISSION_DENIED) {
        return "Location is blocked for this site. Allow location in your browser's site settings " +
            "(the icon at the left of the address bar), and on a Mac also turn on Location Services " +
            "for your browser in System Settings → Privacy & Security. Then try Near me again.";
    }
    if (err.code === err.TIMEOUT) {
        return "Finding your location took too long. Try Near me again.";
    }
    return "Your location isn't available right now. Check that location or Wi-Fi is on, then try again.";
}

document.getElementById("search-by-user-location").addEventListener("click", () => {
    if (!navigator.geolocation) {
        showStatus("Your browser does not support location.");
        return;
    }
    // A Wi-Fi-based position is accurate enough to find nearby restaurants and much faster than GPS.
    const options = {
        enableHighAccuracy: false,
        timeout: 15000,
        maximumAge: 60000
    };
    showStatus("Finding your location…");
    navigator.geolocation.getCurrentPosition(pos => {
        const offset = 3.0 / 1000.0;
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        showUserLocation([lat, lon], pos.coords.accuracy);
        search(boxWhere(lat - offset, lon - offset, lat + offset, lon + offset));
    }, err => {
        showStatus(locationErrorMessage(err));
    }, options);
});

// The part of the map not hidden behind the panels.
function visibleMapBounds() {
    const padding = panelPadding();
    const size = map.getSize();
    return L.latLngBounds(
        map.containerPointToLatLng(padding.topLeft),
        map.containerPointToLatLng([size.x - padding.bottomRight[0], size.y - padding.bottomRight[1]])
    );
}

function visibleAreaKm2() {
    const bounds = visibleMapBounds();
    const kmPerDegree = 111.32;
    const height = (bounds.getNorth() - bounds.getSouth()) * kmPerDegree;
    const width = (bounds.getEast() - bounds.getWest()) * kmPerDegree
        * Math.cos(bounds.getCenter().lat * Math.PI / 180);
    return Math.abs(height * width);
}

function canSearchVisibleArea() {
    return visibleAreaKm2() <= MAX_SEARCH_AREA_KM2;
}

function updateAreaSearchButton() {
    const button = document.getElementById("search-by-map-area");
    const allowed = canSearchVisibleArea();
    button.disabled = !allowed;
    document.getElementById("search-area-label").textContent = allowed ? "Search this area" : "Zoom in to search";
    button.setAttribute("aria-label", allowed ? "Search map area" : "Zoom in to search this area");
    button.title = allowed
        ? "Search the part of the map you can see"
        : "The map shows too much area. Zoom in to search it.";
}

map.on("moveend resize", updateAreaSearchButton);
updateAreaSearchButton();

document.getElementById("search-by-map-area").addEventListener("click", () => {
    if (!canSearchVisibleArea()) {
        updateAreaSearchButton();
        return;
    }
    const bounds = visibleMapBounds();
    search(boxWhere(bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast()), false);
});
