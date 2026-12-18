/**
 * Browser-side mirror of backend/sim_engine.py plus optional WebSocket client.
 * Allows the dashboard to run immediately with zero installs, or stream from FastAPI.
 */

export const MATERIAL_PROFILES = {
  standard: {
    name: "Standard Print Mortar",
    base_viscosity: 35,
    plug_tendency: 1.0,
    rock_factor: 0.0,
    slump_factor: 1.0,
  },
  wet: {
    name: "Wet / High-Slump Mix",
    base_viscosity: 16,
    plug_tendency: 0.35,
    rock_factor: 0.0,
    slump_factor: 1.65,
  },
  dry: {
    name: "Dry / Stiff Mix",
    base_viscosity: 72,
    plug_tendency: 2.2,
    rock_factor: 0.15,
    slump_factor: 0.45,
  },
  rocks: {
    name: "Coarse Aggregate / Rocks",
    base_viscosity: 52,
    plug_tendency: 2.5,
    rock_factor: 1.0,
    slump_factor: 0.7,
  },
  fiber: {
    name: "Fiber-Reinforced Mortar",
    base_viscosity: 58,
    plug_tendency: 1.45,
    rock_factor: 0.1,
    slump_factor: 0.65,
  },
};

export const SCENARIOS = {
  nominal: {
    name: "Nominal Concrete Extrusion",
    description: "Steady mortar feed from hopper through auger, PCP rotor-stator, and mixer.",
    fault: "none",
    rpm: 120,
    viscosity_pas: 35,
    nozzle_restriction: 0.25,
    stator_wear: 0.05,
    hopper_level: 0.85,
  },
  clog: {
    name: "Mixer / Nozzle Clog",
    description: "Downstream blockage spikes line pressure and drives motor torque toward trip.",
    fault: "clog",
    rpm: 120,
    viscosity_pas: 55,
    nozzle_restriction: 0.95,
    stator_wear: 0.05,
    hopper_level: 0.8,
  },
  dry_run: {
    name: "Dry Running (Empty Hopper)",
    description: "No slurry lubrication in the stator causes rapid elastomer heating and zero flow.",
    fault: "dry_run",
    rpm: 150,
    viscosity_pas: 35,
    nozzle_restriction: 0.25,
    stator_wear: 0.1,
    hopper_level: 0.0,
  },
  air_pocket: {
    name: "Air Pocket / Cavitation",
    description: "Entrained air slugs cause pulsating pressure, torque chatter, and gapped extrusion.",
    fault: "air_pocket",
    rpm: 110,
    viscosity_pas: 30,
    nozzle_restriction: 0.25,
    stator_wear: 0.08,
    hopper_level: 0.3,
  },
  worn_stator: {
    name: "Worn PCP Stator Elastomer",
    description: "Excessive rotor-stator clearance causes high back-slip and low output under pressure.",
    fault: "worn_stator",
    rpm: 140,
    viscosity_pas: 25,
    nozzle_restriction: 0.45,
    stator_wear: 0.65,
    hopper_level: 0.85,
  },
  auger_jam: {
    name: "Auger-Hopper Lock Jam",
    description: "Aggregate bridging or misaligned auger lock spikes shaft torque at low flow.",
    fault: "auger_jam",
    rpm: 90,
    viscosity_pas: 60,
    nozzle_restriction: 0.3,
    stator_wear: 0.05,
    hopper_level: 0.75,
  },
};

export class LocalPCPSim {
  constructor(dt = 1 / 120) {
    this.dt = dt;
    this.CAVITY_DISP_L_PER_REV = 0.18;
    this.RATED_TORQUE_NM = 42.0;
    this.TRIP_TORQUE_NM = 58.0;
    this.MAX_PRESSURE_BAR = 28.0;
    this.AMBIENT_TEMP_C = 25.0;
    this.reset();
  }

  reset() {
    this.params = {
      rpm: 120,
      mixer_rpm: 375,
      gear_ratio: 4.0,
      material_type: "standard",
      viscosity_pas: 35,
      actigel_dose: 0.5,
      nozzle_restriction: 0.25,
      stator_wear: 0.05,
      hopper_level: 0.85,
      hopper_auto_drain: false,
      fault: "none",
    };
    this.state = {
      t: 0,
      motor_angle: 0,
      pcp_angle: 0,
      auger_angle: 0,
      mixer_angle: 0,
      flow_lpm: 0,
      ideal_flow_lpm: 0,
      pressure_bar: 0,
      torque_nm: 0,
      stator_temp_c: 28,
      vol_efficiency: 100,
      air_bubble_factor: 1,
      mixer_plug_level: 0,
      slump_index: 1.0,
      alarm: "NORMAL",
    };
    this.history = [];
  }

  setMaterial(type) {
    const mat = MATERIAL_PROFILES[type] || MATERIAL_PROFILES.standard;
    this.params.material_type = type;
    this.params.viscosity_pas = mat.base_viscosity;
    return mat;
  }

  applyScenario(id) {
    const cfg = SCENARIOS[id] || SCENARIOS.nominal;
    this.params.fault = cfg.fault;
    this.params.rpm = cfg.rpm;
    this.params.viscosity_pas = cfg.viscosity_pas;
    this.params.nozzle_restriction = cfg.nozzle_restriction;
    this.params.stator_wear = cfg.stator_wear;
    this.params.hopper_level = cfg.hopper_level;
    return cfg;
  }

  stepFrame(frameDt = 1 / 60) {
    const substeps = Math.max(1, Math.round(frameDt / this.dt));
    const subDt = frameDt / substeps;
    for (let i = 0; i < substeps; i++) {
      this._stepSub(subDt);
    }
    this.history.push({
      t: Number(this.state.t.toFixed(3)),
      rpm: Number(this.params.rpm.toFixed(2)),
      flow_lpm: Number(this.state.flow_lpm.toFixed(3)),
      pressure_bar: Number(this.state.pressure_bar.toFixed(3)),
      torque_nm: Number(this.state.torque_nm.toFixed(3)),
      stator_temp_c: Number(this.state.stator_temp_c.toFixed(2)),
      alarm: this.state.alarm,
    });
    if (this.history.length > 3600) this.history.shift();
  }

  _stepSub(dt) {
    const p = this.params;
    const s = this.state;
    s.t += dt;

    const mat = MATERIAL_PROFILES[p.material_type] || MATERIAL_PROFILES.standard;
    const effectiveHopper = p.fault === "dry_run" ? 0.0 : p.hopper_level;
    const wear = p.fault === "worn_stator" ? Math.max(p.stator_wear, 0.65) : p.stator_wear;

    const motorOmega = (p.rpm * 2 * Math.PI) / 60;
    const pcpRpm = p.rpm / Math.max(0.5, p.gear_ratio);
    const pcpOmega = (pcpRpm * 2 * Math.PI) / 60;
    const mixerOmega = ((p.mixer_rpm ?? 375) * 2 * Math.PI) / 60;

    const jamFactor = p.fault === "auger_jam" ? 0.25 : 1.0;
    s.motor_angle = (s.motor_angle + motorOmega * jamFactor * dt) % (2 * Math.PI);
    s.pcp_angle = (s.pcp_angle + pcpOmega * jamFactor * dt) % (2 * Math.PI);
    s.auger_angle = (s.auger_angle + pcpOmega * 1.15 * jamFactor * dt) % (2 * Math.PI);
    s.mixer_angle = (s.mixer_angle + mixerOmega * (1 - 0.55 * s.mixer_plug_level) * dt) % (2 * Math.PI);

    const idealFlow = pcpRpm * this.CAVITY_DISP_L_PER_REV * jamFactor;
    if (p.hopper_auto_drain && p.fault !== "dry_run" && p.hopper_level > 0 && p.rpm > 0.5) {
      p.hopper_level = Math.max(0, p.hopper_level - (s.flow_lpm / 60.0) * (dt / 6.0));
    }
    const hopperNow = p.fault === "dry_run" ? 0.0 : p.hopper_level;
    let feedFactor = 1.0;
    if (hopperNow <= 0.02) {
      feedFactor = 0.0;
    } else if (hopperNow < 0.28) {
      feedFactor = (hopperNow - 0.02) / 0.26;
    }

    // Progressive mixer plugging driven by Acti-Gel overdosing, dry mix, or rock bridging
    if (feedFactor > 0.1 && p.rpm > 1.0) {
      const overdose = Math.max(0, (p.actigel_dose ?? 0.5) - 0.68) / 0.32;
      const dryness = Math.max(0, (p.viscosity_pas - 48) / 42);
      const rockBridge = mat.rock_factor * Math.max(0, 0.5 + 0.5 * Math.sin(s.t * 3.1));
      const shearFlush = Math.max(0.25, (p.mixer_rpm ?? 375) / 375) * (1 - 0.5 * p.nozzle_restriction);
      const plugRate = (0.18 * Math.pow(overdose, 1.4) + 0.08 * dryness + 0.09 * rockBridge) * mat.plug_tendency;
      const unplugRate = 0.07 * shearFlush * Math.max(0, 1 - overdose) * (1 - 0.4 * dryness);
      s.mixer_plug_level = Math.max(0, Math.min(0.98, s.mixer_plug_level + (plugRate - unplugRate) * dt));
    } else {
      s.mixer_plug_level = Math.max(0, s.mixer_plug_level - 0.03 * dt);
    }

    let restriction = Math.max(p.nozzle_restriction, s.mixer_plug_level * 0.96);
    if (p.fault === "clog") restriction = Math.max(restriction, 0.94);

    let airFactor = 1.0;
    if (p.fault === "air_pocket") {
      const pulse = 0.5 + 0.5 * Math.sin(s.t * 4.5 + 0.7 * Math.sin(s.t * 1.9));
      airFactor = 0.25 + 0.75 * pulse;
    } else if (hopperNow > 0.02 && hopperNow < 0.28) {
      const vortexDepth = 1.0 - (hopperNow - 0.02) / 0.26;
      const pulse = 0.5 + 0.5 * Math.sin(s.t * 5.2 + 0.9 * Math.sin(s.t * 2.1));
      airFactor = Math.max(0.15, 1.0 - vortexDepth * 0.75 * (1.0 - pulse));
    }

    const restrictionGain = 1.0 + 18.0 * Math.pow(restriction, 3.2);
    const actigelFactor = 0.55 + 1.15 * Math.pow(p.actigel_dose ?? 0.5, 1.25);
    const viscosityFactor = Math.max(0.2, (p.viscosity_pas / 35.0) * actigelFactor);
    const rockPulse = mat.rock_factor > 0.3 && p.rpm > 5 ? 1 + 0.22 * Math.sin(s.t * 11) : 1.0;
    const targetPressure = 0.22 * idealFlow * feedFactor * airFactor * viscosityFactor * restrictionGain * rockPulse;

    const slipCoeff = (0.04 + 0.85 * Math.pow(wear, 1.6)) / Math.max(0.3, viscosityFactor);
    const netFlow = Math.max(
      0,
      idealFlow * feedFactor * airFactor * (1 - 0.75 * s.mixer_plug_level) - slipCoeff * s.pressure_bar * 0.35
    );

    s.pressure_bar += ((targetPressure - s.pressure_bar) / 0.25) * dt;
    s.pressure_bar = Math.max(0, Math.min(45, s.pressure_bar));

    s.ideal_flow_lpm = idealFlow;
    s.flow_lpm = netFlow;
    s.vol_efficiency = idealFlow > 1e-4 ? (netFlow / idealFlow) * 100 : 100;
    s.air_bubble_factor = airFactor * feedFactor;
    s.slump_index = Math.max(
      0.25,
      Math.min(2.0, mat.slump_factor * (1.25 - 0.85 * (p.actigel_dose ?? 0.5)) * (35 / Math.max(15, p.viscosity_pas)))
    );

    const sealFriction = p.rpm > 0.5 ? 2.4 : 0;
    const dryFriction = p.rpm > 0.5 ? 9.5 * (1 - feedFactor) : 0;
    const viscousDrag = 0.08 * viscosityFactor * pcpRpm + 0.008 * viscosityFactor * (p.mixer_rpm ?? 375);
    const plugDrag = 26.0 * Math.pow(s.mixer_plug_level, 1.3);
    const hydraulicTorque = (1.35 * s.pressure_bar) / Math.max(1.0, p.gear_ratio / 4.0);
    const jamTorque = p.fault === "auger_jam" && p.rpm > 1 ? 34 + 6 * Math.sin(s.t * 18) : 0;
    const rockChatter = mat.rock_factor > 0.3 && p.rpm > 5 ? 5.5 * Math.abs(Math.sin(s.t * 14)) : 0;
    const chatter = p.fault === "air_pocket" ? 3.5 * (1 - airFactor) : 0;

    s.torque_nm = sealFriction + dryFriction + viscousDrag + hydraulicTorque + plugDrag + jamTorque + rockChatter + chatter;

    const heatGen = 0.04 * pcpRpm * (1 - 0.75 * feedFactor) + 0.012 * s.torque_nm;
    const cooling = (feedFactor > 0.2 ? 0.08 : 0.015) * (s.stator_temp_c - this.AMBIENT_TEMP_C);
    s.stator_temp_c = Math.max(this.AMBIENT_TEMP_C, Math.min(140, s.stator_temp_c + (heatGen - cooling) * dt));

    if (s.torque_nm >= this.TRIP_TORQUE_NM || s.pressure_bar >= this.MAX_PRESSURE_BAR || s.stator_temp_c >= 85) {
      s.alarm = "TRIP";
    } else if (
      s.torque_nm >= this.RATED_TORQUE_NM ||
      s.pressure_bar >= 20 ||
      s.stator_temp_c >= 62 ||
      (p.rpm > 10 && feedFactor < 0.1)
    ) {
      s.alarm = "WARNING";
    } else {
      s.alarm = "NORMAL";
    }
  }

  getState() {
    return {
      params: { ...this.params },
      state: {
        t: Number(this.state.t.toFixed(3)),
        motor_angle: Number(this.state.motor_angle.toFixed(4)),
        pcp_angle: Number(this.state.pcp_angle.toFixed(4)),
        auger_angle: Number(this.state.auger_angle.toFixed(4)),
        mixer_angle: Number(this.state.mixer_angle.toFixed(4)),
        flow_lpm: Number(this.state.flow_lpm.toFixed(2)),
        ideal_flow_lpm: Number(this.state.ideal_flow_lpm.toFixed(2)),
        pressure_bar: Number(this.state.pressure_bar.toFixed(2)),
        torque_nm: Number(this.state.torque_nm.toFixed(2)),
        stator_temp_c: Number(this.state.stator_temp_c.toFixed(1)),
        vol_efficiency: Number(this.state.vol_efficiency.toFixed(1)),
        air_bubble_factor: Number(this.state.air_bubble_factor.toFixed(2)),
        mixer_plug_level: Number(this.state.mixer_plug_level.toFixed(3)),
        slump_index: Number(this.state.slump_index.toFixed(2)),
        alarm: this.state.alarm,
      },
    };
  }
}
