/* ============================================================
   app.js — Smart Parking IoT v2
   
   PERBAIKAN v2:
   1. Tombol Buka/Tutup pakai command TERPISAH
      openGateIn  → buka gate masuk
      closeGateIn → tutup gate masuk  (command baru)
      openGateOut → buka gate keluar
      closeGateOut→ tutup gate keluar (command baru)
      Ini mencegah gate langsung nutup setelah dibuka.

   2. Detektor ESP32 Offline via timestamp
      ESP32 ping setiap 3 detik → tulis lastPing ke Firebase
      Website cek setiap 5 detik: jika lastPing tidak berubah
      lebih dari 8 detik → tampilkan Offline + Disconnected
   ============================================================ */

// ============================================================
//  FIREBASE CONFIG
// ============================================================
// Your web app's Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyDgF9Gxw_2RFw9ovz8Dw5_Md2oKsxZw8dQ",
  authDomain: "smart-paarking-302ed.firebaseapp.com",
  databaseURL: "https://smart-paarking-302ed-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "smart-paarking-302ed",
  storageBucket: "smart-paarking-302ed.firebasestorage.app",
  messagingSenderId: "357132781881",
  appId: "1:357132781881:web:192a1103b95aee73bfc0e8"
};

const USER_EMAIL    = "smartparking@gmail.com";
const USER_PASSWORD = "12345678";

// ============================================================
//  INIT FIREBASE
// ============================================================
firebase.initializeApp(firebaseConfig);
var auth = firebase.auth();
var db   = firebase.database();

console.log("Firebase initialized");

// ============================================================
//  VARIABEL UNTUK DETEKSI OFFLINE (FIX MASALAH 3)
//
//  Cara kerja:
//  - ESP32 tulis lastPing (angka uptime) ke Firebase tiap 3 detik
//  - Website simpan nilai lastPing yang terakhir diterima
//  - Website punya timer setInterval tiap 5 detik
//  - Di setiap tick timer: bandingkan lastPing sekarang vs sebelumnya
//  - Jika SAMA (tidak berubah) selama > 8 detik → ESP32 offline
//  - Jika BERBEDA (berubah) → ESP32 online
// ============================================================
var lastPingValue     = null;   // nilai lastPing terakhir dari Firebase
var lastPingTime      = null;   // waktu (ms) website terakhir melihat perubahan ping
var OFFLINE_THRESHOLD = 8000;   // 8 detik tidak ada ping → anggap offline

// ============================================================
//  LOGIN FIREBASE AUTH
// ============================================================
auth.signInWithEmailAndPassword(USER_EMAIL, USER_PASSWORD)
  .then(function(credential) {
    console.log("Login berhasil:", credential.user.email);
    setFirebaseStatus(true);
    startAllListeners();
    startOfflineDetector();  // mulai cek offline setelah login
  })
  .catch(function(error) {
    console.error("Login gagal:", error.code, error.message);
    setFirebaseStatus(false);
    if (error.code === "auth/user-not-found" || error.code === "auth/invalid-credential") {
      alert("User belum dibuat atau password salah!\n\nBuka Firebase Console → Authentication → Users → Add User\nEmail: " + USER_EMAIL + "\nPassword: " + USER_PASSWORD);
    }
  });

// ============================================================
//  LISTENER REALTIME
// ============================================================
function startAllListeners() {

  db.ref("parking/slots/available").on("value", function(snap) {
    var val = snap.val();
    if (val === null) return;
    document.getElementById("val-available").textContent = val;
    updateSlotBar(val);
    updateStatusBadge(val);
    pushChartData(val);
  });

  db.ref("parking/slots/total").on("value", function(snap) {
    var val = snap.val();
    if (val === null) return;
    document.getElementById("val-total").textContent       = val;
    document.getElementById("val-total-2").textContent     = val;
    document.getElementById("bar-total-label").textContent = val;
  });

  db.ref("parking/sensors/distanceIn").on("value", function(snap) {
    var val = snap.val();
    if (val === null) return;
    document.getElementById("val-dist-in").textContent = val + " cm";
  });

  db.ref("parking/sensors/distanceOut").on("value", function(snap) {
    var val = snap.val();
    if (val === null) return;
    document.getElementById("val-dist-out").textContent = val + " cm";
  });

  db.ref("parking/gates/gateIn").on("value", function(snap) {
    setGateUI("gate-in", snap.val() || "CLOSED");
  });

  db.ref("parking/gates/gateOut").on("value", function(snap) {
    setGateUI("gate-out", snap.val() || "CLOSED");
  });

  // --------------------------------------------------------
  //  LISTENER PING — untuk deteksi offline (FIX MASALAH 3)
  //  Setiap kali lastPing berubah (ESP32 masih hidup),
  //  simpan waktu sekarang ke lastPingTime
  // --------------------------------------------------------
  db.ref("parking/system/lastPing").on("value", function(snap) {
    var val = snap.val();
    if (val === null) return;

    if (val !== lastPingValue) {
      // Nilai berubah → ESP32 masih kirim data → online
      lastPingValue = val;
      lastPingTime  = Date.now();
      setESPStatus(true);
    }
  });

  db.ref("parking/system/lastUpdate").on("value", function(snap) {
    if (snap.val()) {
      document.getElementById("val-last-update").textContent =
        new Date().toLocaleTimeString("id-ID");
    }
  });

  console.log("Semua listener aktif");
}

// ============================================================
//  OFFLINE DETECTOR — cek tiap 5 detik (FIX MASALAH 3)
//
//  Jika lastPingTime sudah lebih dari OFFLINE_THRESHOLD ms
//  yang lalu tanpa update → ESP32 offline / tidak terhubung
// ============================================================
function startOfflineDetector() {
  setInterval(function() {
    if (lastPingTime === null) {
      // Belum pernah terima ping sama sekali → offline
      setESPStatus(false);
      return;
    }
    var elapsed = Date.now() - lastPingTime;
    if (elapsed > OFFLINE_THRESHOLD) {
      // Sudah lebih dari 8 detik tidak ada ping → offline
      setESPStatus(false);
      console.log("ESP32 offline — terakhir ping " + Math.round(elapsed/1000) + " detik lalu");
    }
  }, 5000); // cek setiap 5 detik
}

// ============================================================
//  FUNGSI KONTROL GATE (FIX MASALAH 2)
//
//  PERUBAHAN dari versi sebelumnya:
//  - Sebelumnya: openGateIn = true/false (satu command untuk buka & tutup)
//    Akibat: ESP32 baca false setelah reset → tutup lagi
//
//  - Sekarang: command TERPISAH
//    openGateIn  = true → hanya buka
//    closeGateIn = true → hanya tutup
//    Setelah dieksekusi ESP32 reset ke false → tidak ada efek samping
// ============================================================

function openGateIn() {
  db.ref("parking/commands").update({ openGateIn: true })
    .then(function() { console.log("CMD: buka gate masuk"); })
    .catch(function(e) { console.error("Error:", e.message); });
}

function closeGateIn() {
  db.ref("parking/commands").update({ closeGateIn: true })
    .then(function() { console.log("CMD: tutup gate masuk"); })
    .catch(function(e) { console.error("Error:", e.message); });
}

function openGateOut() {
  db.ref("parking/commands").update({ openGateOut: true })
    .then(function() { console.log("CMD: buka gate keluar"); })
    .catch(function(e) { console.error("Error:", e.message); });
}

function closeGateOut() {
  db.ref("parking/commands").update({ closeGateOut: true })
    .then(function() { console.log("CMD: tutup gate keluar"); })
    .catch(function(e) { console.error("Error:", e.message); });
}

function resetSlots() {
  db.ref("parking/commands").update({ resetSlots: true })
    .then(function() { console.log("CMD: reset slot"); })
    .catch(function(e) { console.error("Error:", e.message); });
}

// ============================================================
//  GRAFIK REALTIME — Chart.js
// ============================================================
var MAX_POINTS  = 30;
var chartLabels = [];
var chartData   = [];
var slotChart   = null;

document.addEventListener("DOMContentLoaded", function() {
  var ctx = document.getElementById("slotChart").getContext("2d");
  slotChart = new Chart(ctx, {
    type: "line",
    data: {
      labels:   chartLabels,
      datasets: [{
        label:                "Slot Tersedia",
        data:                 chartData,
        borderColor:          "#22d3ee",
        backgroundColor:      "rgba(34,211,238,0.08)",
        pointBackgroundColor: "#22d3ee",
        pointRadius:          3,
        pointHoverRadius:     5,
        borderWidth:          2,
        tension:              0.4,
        fill:                 true
      }]
    },
    options: {
      responsive: true,
      animation:  { duration: 300 },
      scales: {
        x: { grid: { color: "rgba(255,255,255,0.04)" }, ticks: { color: "#6b7280", font: { size: 10 }, maxTicksLimit: 6 } },
        y: { beginAtZero: true, grid: { color: "rgba(255,255,255,0.04)" }, ticks: { color: "#6b7280", font: { size: 10 }, stepSize: 1 } }
      },
      plugins: {
        legend:  { labels: { color: "#6b7280", font: { size: 11 }, boxWidth: 12 } },
        tooltip: { backgroundColor: "#141720", borderColor: "#252a38", borderWidth: 1, titleColor: "#e2e8f0", bodyColor: "#22d3ee" }
      }
    }
  });
  document.getElementById("footer-year").textContent = new Date().getFullYear();
});

function pushChartData(value) {
  if (!slotChart) return;
  chartLabels.push(new Date().toLocaleTimeString("id-ID"));
  chartData.push(value);
  if (chartLabels.length > MAX_POINTS) { chartLabels.shift(); chartData.shift(); }
  slotChart.update();
}

function clearChart() {
  chartLabels.length = 0;
  chartData.length   = 0;
  if (slotChart) slotChart.update();
}

// ============================================================
//  HELPER UI
// ============================================================

function setFirebaseStatus(ok) {
  var el = document.getElementById("firebase-status");
  if (!el) return;
  el.textContent = ok ? "Connected" : "Disconnected";
  el.className   = "badge " + (ok ? "badge-green" : "badge-red");
}

// FIX MASALAH 3 — setESPStatus sekarang dipanggil dari dua tempat:
// 1. Listener lastPing (online saat ping berubah)
// 2. startOfflineDetector() (offline saat ping tidak berubah > 8 detik)
function setESPStatus(online) {
  var el  = document.getElementById("esp-status");
  var dot = document.getElementById("esp-dot");
  if (!el || !dot) return;
  el.textContent = online ? "Online" : "Offline";
  el.className   = "badge " + (online ? "badge-green" : "badge-red");
  dot.className  = "status-dot " + (online ? "dot-green" : "dot-red");
}

function setGateUI(id, status) {
  var badge = document.getElementById(id + "-badge");
  if (!badge) return;
  var isOpen        = (status === "OPEN");
  badge.textContent = isOpen ? "OPEN" : "CLOSED";
  badge.className   = "gate-badge " + (isOpen ? "gate-open" : "gate-closed");
}

function updateStatusBadge(available) {
  var pill  = document.getElementById("parking-status-badge");
  var valEl = document.getElementById("val-available");
  var total = parseInt(document.getElementById("val-total").textContent) || 10;
  if (!pill) return;
  if (available === 0) {
    pill.textContent = "PENUH"; pill.className = "status-pill pill-red";
    if (valEl) valEl.style.color = "#ef4444";
  } else if (available < Math.ceil(total * 0.3)) {
    pill.textContent = "HAMPIR PENUH"; pill.className = "status-pill pill-yellow";
    if (valEl) valEl.style.color = "#eab308";
  } else {
    pill.textContent = "TERSEDIA"; pill.className = "status-pill pill-green";
    if (valEl) valEl.style.color = "#22d3ee";
  }
}

function updateSlotBar(available) {
  var total   = parseInt(document.getElementById("val-total").textContent) || 10;
  var used    = total - available;
  var pct     = (used / total) * 100;
  var bar     = document.getElementById("slot-bar-fill");
  var usedLbl = document.getElementById("slot-used-label");
  if (!bar) return;
  bar.style.width      = pct + "%";
  bar.style.background = pct >= 100 ? "#ef4444" : pct >= 70 ? "#eab308" : "#22c55e";
  if (usedLbl) usedLbl.textContent = used;
}
