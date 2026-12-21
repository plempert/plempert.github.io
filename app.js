const API_URL = "https://data.cityofnewyork.us/resource/43nn-pn8j.json";
// The API returns 1000 rows unless asked for more.
const ROW_LIMIT = 5000;

// center of the map
const center = [40.712, -74.006];

// Create the map
const map = L.map('map-view').setView(center, 10);
let markers = [];

// Set up the OSM layer
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
}).addTo(map);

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

function makeViewButton(restaurant) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-secondary btn-sm ml-4";
    button.textContent = "View";
    button.addEventListener("click", () => showViolations(restaurant.camis, restaurant.dba));
    return button;
}

const PEST_COLORS = { fill: "#8b0000", text: "#fff" };
const CLEAN_COLORS = { fill: "#90ee90", text: "#1a1a1a" };

// grade is "A", "B", "C" or null; with no grade the pin shows a plain white dot.
function pinIcon(colors, grade) {
    const center = grade
        ? `<text x="12.5" y="17" text-anchor="middle" font-family="sans-serif" font-size="13"
                 font-weight="bold" fill="${colors.text}">${grade}</text>`
        : `<circle cx="12.5" cy="12.5" r="4.5" fill="#fff"/>`;
    return L.divIcon({
        className: "",
        html: `<svg xmlns="http://www.w3.org/2000/svg" width="25" height="41" viewBox="0 0 25 41">
            <path d="M12.5 0C5.6 0 0 5.6 0 12.5 0 21.9 12.5 41 12.5 41S25 21.9 25 12.5C25 5.6 19.4 0 12.5 0z"
                  fill="${colors.fill}" stroke="#333" stroke-width="1"/>
            ${center}
        </svg>`,
        iconSize: [25, 41],
        iconAnchor: [12.5, 41],
        popupAnchor: [0, -36]
    });
}

const iconCache = new Map();
function iconFor(restaurant) {
    const key = `${restaurant.hasPestViolation}-${restaurant.currentGrade}`;
    if (!iconCache.has(key)) {
        const colors = restaurant.hasPestViolation ? PEST_COLORS : CLEAN_COLORS;
        iconCache.set(key, pinIcon(colors, restaurant.currentGrade));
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

function addMarkers(restaurants) {
    markers.forEach(marker => map.removeLayer(marker));
    markers = [];

    const located = restaurants.filter(hasLocation);
    located.forEach(restaurant => {
        const popupContent = document.createElement("div");
        const name = document.createElement("b");
        name.textContent = restaurant.dba;
        const grade = document.createElement("div");
        grade.textContent = gradeLabel(restaurant);
        popupContent.append(name, makeViewButton(restaurant), grade);

        const marker = L.marker([restaurant.latitude, restaurant.longitude], {
            icon: iconFor(restaurant),
            title: `${restaurant.dba}: ${gradeLabel(restaurant)}`
        });
        marker.addTo(map).bindPopup(popupContent);
        markers.push(marker);
    });

    if (located.length > 0) {
        map.fitBounds(located.map(r => [r.latitude, r.longitude]));
    }
}

function fillRestaurantsTable(restaurants) {
    const tableBody = document.querySelector("#restaurants-table-body");
    tableBody.innerHTML = "";
    restaurants.forEach(restaurant => {
        const row = document.createElement("tr");
        row.className = restaurant.hasPestViolation ? "row-pest" : "row-clean";
        row.innerHTML = `
            <td>${escapeHtml(restaurant.dba)}</td>
            <td>${escapeHtml(restaurant.building)} ${escapeHtml(restaurant.street)}, ${escapeHtml(restaurant.boro)} ${escapeHtml(restaurant.zipcode)}</td>
            <td class="grade-cell">${escapeHtml(restaurant.currentGrade || "–")}</td>
            <td></td>`;
        row.lastElementChild.append(makeViewButton(restaurant));
        tableBody.append(row);
    });
}

function isPest(description) {
    const text = (description || "").toLowerCase();
    return ['rats', 'roaches', 'mice'].some(pest => text.includes(pest));
}

async function showViolations(camis, restaurantName) {
    let rows;
    try {
        rows = await queryInspections(`camis = ${soqlString(camis)}`, "inspection_date DESC");
    } catch (err) {
        showStatus(`Could not load violations: ${err.message}`);
        return;
    }
    showStatus("");

    const tableBody = document.querySelector("#tableBody");
    if (rows.length === 0) {
        tableBody.innerHTML = `<tr><td colspan="2">No inspections found.</td></tr>`;
    } else {
        tableBody.innerHTML = rows.map(row => {
            const rowClass = isPest(row.violation_description) ? " class='table-danger'" : "";
            const date = (row.inspection_date || "").slice(0, 10);
            const description = row.violation_description || "No violations recorded.";
            return `<tr${rowClass}>
                <td class="nowrap">${escapeHtml(date)}</td>
                <td>${escapeHtml(description)}</td>
            </tr>`;
        }).join('');
    }

    const nameElement = document.getElementById("restaurant-name");
    nameElement.innerHTML = `<h2>${escapeHtml(restaurantName || rows[0]?.dba)}</h2>`;
    nameElement.classList.remove('d-none');
    document.getElementById("violations").classList.remove('d-none');
    nameElement.scrollIntoView({behavior: "smooth", block: "start", inline: "nearest"});
}

function showRestaurants(rows) {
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

    addMarkers(restaurants);
    fillRestaurantsTable(restaurants);

    if (restaurants.length === 0) {
        showStatus("No restaurants found.");
    } else if (rows.length >= ROW_LIMIT) {
        showStatus("Too many results: some restaurants may be missing. Try a smaller area.");
    } else {
        showStatus("");
    }
}

async function search(where) {
    showStatus("Searching…");
    try {
        showRestaurants(await queryInspections(where, "inspection_date DESC"));
    } catch (err) {
        showStatus(`Search failed: ${err.message}`);
    }
}

function boxWhere(south, west, north, east) {
    return `latitude > ${south} and latitude < ${north} and longitude > ${west} and longitude < ${east}`;
}

document.getElementById("submit").addEventListener("click", () => {
    const buildingNumber = document.getElementById("building_number").value.trim();
    if (!buildingNumber) {
        showStatus("Enter a building number to search.");
        return;
    }
    search(`building = ${soqlString(buildingNumber)}`);
});

document.getElementById("toggle-map-view").addEventListener("click", () => {
    document.getElementById("map-view").classList.remove('d-none');
    document.getElementById("list-view").classList.add('d-none');
    map.invalidateSize();
});

document.getElementById("toggle-list-view").addEventListener("click", () => {
    document.getElementById("map-view").classList.add('d-none');
    document.getElementById("list-view").classList.remove('d-none');
    map.invalidateSize();
});

document.getElementById("search-by-user-location").addEventListener("click", () => {
    if (!navigator.geolocation) {
        showStatus("Your browser does not support location.");
        return;
    }
    const options = {
        enableHighAccuracy: true,
        timeout: 5000,
        maximumAge: 0
    };
    showStatus("Finding your location…");
    navigator.geolocation.getCurrentPosition(pos => {
        const offset = 3.0 / 1000.0;
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        search(boxWhere(lat - offset, lon - offset, lat + offset, lon + offset));
    }, err => {
        showStatus(`Could not get your location: ${err.message}`);
    }, options);
});

document.getElementById("search-by-map-area").addEventListener("click", () => {
    const bounds = map.getBounds();
    search(boxWhere(bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast()));
});
