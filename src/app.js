import { EAxisViewport } from "./scene3d.js";
import { LocalPCPSim, SCENARIOS, MATERIAL_PROFILES } from "./physics.js";
import { TelemetryChart } from "./charts.js";
import { PARTS_CATALOG, MAINTENANCE_STEPS } from "./partsCatalog.js";

const sim = new LocalPCPSim();
let running = false;
let simSpeed = 1.0;
let ws = null;
let backendMode = "browser"; // "browser" | "python"
let mysteryFaultId = null;

// DOM refs
const viewportEl = document.getElementById("viewport");
const chartEl = document.getElementById("telemetryCanvas");
const chart = new TelemetryChart(chartEl);

const playBtn = document.getElementById("playBtn");
const pauseBtn = document.getElementById("pauseBtn");
const stepBtn = document.getElementById("stepBtn");
const resetBtn = document.getElementById("resetBtn");
const speedSelect = document.getElementById("speedSelect");
const xrayBtn = document.getElementById("xrayBtn");
const plugsBtn = document.getElementById("plugsBtn");
const camResetBtn = document.getElementById("camResetBtn");
const explodeSlider = document.getElementById("explodeSlider");
const explodeVal = document.getElementById("explodeVal");
const backendBadge = document.getElementById("backendBadge");
const alarmBadge = document.getElementById("alarmBadge");
const exportBtn = document.getElementById("exportBtn");
const materialSelect = document.getElementById("materialSelect");
const matBadge = document.getElementById("matBadge");
const actigelHint = document.getElementById("actigelHint");

const partTitle = document.getElementById("partTitle");
const partRole = document.getElementById("partRole");
const partCheck = document.getElementById("partCheck");

function showPartInspector(key) {
  const info = PARTS_CATALOG[key];
  if (!info) return;
  partTitle.textContent = info.name;
  partRole.textContent = info.role;
  partCheck.textContent = "Inspection: " + info.check;
}

const viewport = new EAxisViewport(viewportEl, (key) => {
  showPartInspector(key);
  // Switch to Maintenance tab only if already inspecting, or keep user on current tab
});

// Try optional Python FastAPI backend if running locally
function tryConnectBackend() {
  try {
    const socket = new WebSocket("ws://localhost:8000/ws/sim");
    socket.onopen = () => {
      ws = socket;
      backendMode = "python";
      backendBadge.textContent = "Backend: Python FastAPI";
      backendBadge.className = "badge NORMAL";
    };
    socket.onmessage = (ev) => {
      const payload = JSON.parse(ev.data);
      applyPayload(payload);
    };
    socket.onerror = () => {
      socket.close();
    };
    socket.onclose = () => {
      if (backendMode === "python") {
        ws = null;
        backendMode = "browser";
        backendBadge.textContent = "Backend: Standalone Browser";
        backendBadge.className = "badge";
      }
    };
  } catch {
    backendMode = "browser";
  }
}

function sendCmd(obj) {
  if (backendMode === "python" && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
    return true;
  }
  return false;
}

function applyPayload(payload) {
  const st = payload.state;
  viewport.updateSimState(st);

  document.getElementById("mFlow").textContent = `${st.flow_lpm.toFixed(1)} L/m`;
  document.getElementById("mPressure").textContent = `${st.pressure_bar.toFixed(1)} bar`;
  document.getElementById("mTorque").textContent = `${st.torque_nm.toFixed(1)} N·m`;
  document.getElementById("mTemp").textContent = `${st.stator_temp_c.toFixed(1)} °C`;
  const plugPct = Math.round((st.mixer_plug_level || 0) * 100);
  const plugEl = document.getElementById("mPlug");
  plugEl.textContent = `${plugPct}%`;
  plugEl.style.color = plugPct >= 55 ? "#ef4444" : plugPct >= 25 ? "#f59e0b" : "#e2e8f0";
  document.getElementById("mEff").textContent = `${st.vol_efficiency.toFixed(0)}%`;

  alarmBadge.textContent = st.alarm;
  alarmBadge.className = `badge ${st.alarm}`;

  if (running || st.t > 0) {
    chart.push(st);
  }
}

// Parameter slider bindings
const sliderDefs = [
  { id: "rpmSlider", param: "rpm", out: "rpmVal", fmt: (v) => `${v} RPM` },
  { id: "mixerRpmSlider", param: "mixer_rpm", out: "mixerRpmVal", fmt: (v) => `${v} RPM` },
  { id: "gearSlider", param: "gear_ratio", out: "gearVal", fmt: (v) => `${Number(v).toFixed(1)} : 1` },
  { id: "viscSlider", param: "viscosity_pas", out: "viscVal", fmt: (v) => `${v} Pa·s` },
  { id: "actigelSlider", param: "actigel_dose", out: "actigelVal", fmt: (v) => `${Math.round(v * 100)}%` },
  { id: "nozzleSlider", param: "nozzle_restriction", out: "nozzleVal", fmt: (v) => `${Math.round(v * 100)}%` },
  { id: "wearSlider", param: "stator_wear", out: "wearVal", fmt: (v) => `${Math.round(v * 100)}%` },
  { id: "hopperSlider", param: "hopper_level", out: "hopperVal", fmt: (v) => `${Math.round(v * 100)}%` },
];

function updateActigelHint(dose) {
  if (!actigelHint) return;
  if (dose < 0.25) {
    actigelHint.textContent = "Low dose — runny / high slump at nozzle";
    actigelHint.style.color = "#38bdf8";
  } else if (dose <= 0.68) {
    actigelHint.textContent = "Optimal cohesion — clean firm extrusion";
    actigelHint.style.color = "#10b981";
  } else {
    actigelHint.textContent = "Over-dosed (>70%) — rapid stiffening & mixer plugging!";
    actigelHint.style.color = "#f59e0b";
  }
}

function syncSlidersFromParams(p) {
  for (const s of sliderDefs) {
    const el = document.getElementById(s.id);
    const out = document.getElementById(s.out);
    if (!el || p[s.param] === undefined) continue;
    el.value = p[s.param];
    out.textContent = s.fmt(p[s.param]);
  }
  if (p.actigel_dose !== undefined) {
    viewport.setActigelDose(p.actigel_dose);
    updateActigelHint(p.actigel_dose);
  }
  if (p.material_type !== undefined && materialSelect) {
    materialSelect.value = p.material_type;
    matBadge.textContent = p.material_type.toUpperCase();
    viewport.setMaterialType(p.material_type);
  }
}

materialSelect.addEventListener("change", () => {
  const matType = materialSelect.value;
  const mat = sim.setMaterial(matType);
  matBadge.textContent = matType.toUpperCase();
  viewport.setMaterialType(matType);
  syncSlidersFromParams(sim.params);
  sendCmd({ cmd: "set_params", params: { material_type: matType, viscosity_pas: mat.base_viscosity } });
});

for (const s of sliderDefs) {
  const el = document.getElementById(s.id);
  const out = document.getElementById(s.out);
  el.addEventListener("input", () => {
    const val = Number(el.value);
    out.textContent = s.fmt(val);
    sim.params[s.param] = val;
    if (s.param === "actigel_dose") {
      viewport.setActigelDose(val);
      updateActigelHint(val);
    }
    sendCmd({ cmd: "set_params", params: { [s.param]: val } });
  });
}

// Scenario buttons
const scenarioList = document.getElementById("scenarioList");
const mysterySelect = document.getElementById("mysteryGuess");

Object.entries(SCENARIOS).forEach(([id, cfg]) => {
  const btn = document.createElement("button");
  btn.className = "scenario-btn";
  btn.innerHTML = `<strong>${cfg.name}</strong><small>${cfg.description}</small>`;
  btn.addEventListener("click", () => {
    mysteryFaultId = null;
    document.getElementById("mysteryFeedback").textContent = "";
    sim.applyScenario(id);
    syncSlidersFromParams(sim.params);
    sendCmd({ cmd: "scenario", id });
    if (!running) {
      running = true;
      sendCmd({ cmd: "play" });
    }
  });
  scenarioList.appendChild(btn);

  if (id !== "nominal") {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = cfg.name;
    mysterySelect.appendChild(opt);
  }
});

// Mystery Fault Challenge
document.getElementById("startMysteryBtn").addEventListener("click", () => {
  const faultKeys = Object.keys(SCENARIOS).filter((k) => k !== "nominal");
  mysteryFaultId = faultKeys[Math.floor(Math.random() * faultKeys.length)];
  sim.reset();
  sim.applyScenario(mysteryFaultId);
  syncSlidersFromParams({
    rpm: 120,
    mixer_rpm: 375,
    gear_ratio: 4.0,
    viscosity_pas: 35,
    nozzle_restriction: 0.25,
    stator_wear: 0.05,
    hopper_level: 0.85,
  }); // Keep sliders neutral during mystery quiz
  sendCmd({ cmd: "scenario", id: mysteryFaultId });
  running = true;
  sendCmd({ cmd: "play" });
  document.getElementById("mysteryFeedback").textContent =
    "Mystery fault active! Watch the 3D machine & live telemetry to diagnose it.";
});

document.getElementById("checkMysteryBtn").addEventListener("click", () => {
  const fb = document.getElementById("mysteryFeedback");
  if (!mysteryFaultId) {
    fb.textContent = "Click 'Start Mystery Challenge' first.";
    return;
  }
  const guess = mysterySelect.value;
  if (guess === mysteryFaultId) {
    fb.textContent = `Correct! Active fault: ${SCENARIOS[mysteryFaultId].name}.`;
  } else {
    fb.textContent = `Not quite — check pressure, torque, temp, and extrusion gaps, then try again.`;
  }
});

// Maintenance checklist
const stepList = document.getElementById("maintenanceList");
MAINTENANCE_STEPS.forEach((step) => {
  const btn = document.createElement("button");
  btn.className = "step-btn";
  btn.innerHTML = `<strong>${step.title}</strong><small>${step.detail}</small>`;
  btn.addEventListener("click", () => {
    viewport.selectPart(step.partKey);
    showPartInspector(step.partKey);
    if (Number(explodeSlider.value) < 40) {
      explodeSlider.value = 65;
      explodeVal.textContent = "65%";
      viewport.setExplode(0.65);
    }
  });
  stepList.appendChild(btn);
});

// Tabs
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-body").forEach((p) => p.classList.add("hidden"));
    btn.classList.add("active");
    document.getElementById(btn.dataset.tab).classList.remove("hidden");
  });
});

// Transport & View Controls
playBtn.addEventListener("click", () => {
  running = true;
  sendCmd({ cmd: "play" });
});
pauseBtn.addEventListener("click", () => {
  running = false;
  sendCmd({ cmd: "pause" });
});
stepBtn.addEventListener("click", () => {
  running = false;
  if (!sendCmd({ cmd: "step" })) {
    sim.stepFrame(1 / 60);
    applyPayload(sim.getState());
  }
});
resetBtn.addEventListener("click", () => {
  running = false;
  sim.reset();
  syncSlidersFromParams(sim.params);
  chart.clear();
  if (!sendCmd({ cmd: "reset" })) {
    applyPayload(sim.getState());
  }
});
speedSelect.addEventListener("change", () => {
  simSpeed = Number(speedSelect.value);
  sendCmd({ cmd: "set_params", speed: simSpeed });
});

xrayBtn.addEventListener("click", () => {
  const next = !viewport.xray;
  viewport.setXray(next);
  xrayBtn.classList.toggle("active", next);
});

plugsBtn.addEventListener("click", () => {
  const next = !viewport.showPlugs;
  viewport.setShowPlugs(next);
  plugsBtn.classList.toggle("active", next);
});

camResetBtn.addEventListener("click", () => viewport.resetCamera());

explodeSlider.addEventListener("input", () => {
  const pct = Number(explodeSlider.value);
  explodeVal.textContent = `${pct}%`;
  viewport.setExplode(pct / 100);
});

exportBtn.addEventListener("click", () => {
  const rows = sim.history;
  if (rows.length === 0) return;
  const header = "t,rpm,flow_lpm,pressure_bar,torque_nm,stator_temp_c,alarm\n";
  const body = rows
    .map((r) => `${r.t},${r.rpm},${r.flow_lpm},${r.pressure_bar},${r.torque_nm},${r.stator_temp_c},${r.alarm}`)
    .join("\n");
  const blob = new Blob([header + body], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "eaxis_pcp_telemetry.csv";
  a.click();
  URL.revokeObjectURL(url);
});

// Main 60 Hz browser simulation tick (paused automatically when Python WS drives state)
setInterval(() => {
  if (backendMode === "browser" && running) {
    sim.stepFrame((1 / 60) * simSpeed);
    applyPayload(sim.getState());
  }
}, 1000 / 60);

// Initialize UI
syncSlidersFromParams(sim.params);
applyPayload(sim.getState());
tryConnectBackend();
