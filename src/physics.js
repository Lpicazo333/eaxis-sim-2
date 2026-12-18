/**
 * Browser-side mirror of backend/sim_engine.py plus optional WebSocket client.
 * Allows the dashboard to run immediately with zero installs, or stream from FastAPI.
 */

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
      viscosity_pas: 35,
      actigel_dose: 0.5,
      nozzle_restriction: 0.25,
      stator_wear: 0.05,
      hopper_level: 0.85,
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
      alarm: "NORMAL",
    };
    this.history = [];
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

    const effectiveHopper = p.fault === "dry_run" ? 0.0 : p.hopper_level;
    const restriction = p.fault === "clog" ? Math.max(p.nozzle_restriction, 0.94) : p.nozzle_restriction;
    const wear = p.fault === "worn_stator" ? Math.max(p.stator_wear, 0.65) : p.stator_wear;

    const motorOmega = (p.rpm * 2 * Math.PI) / 60;
    const pcpRpm = p.rpm / Math.max(0.5, p.gear_ratio);
    const pcpOmega = (pcpRpm * 2 * Math.PI) / 60;
    const mixerOmega = ((p.mixer_rpm ?? 375) * 2 * Math.PI) / 60;

    const jamFactor = p.fault === "auger_jam" ? 0.25 : 1.0;
    s.motor_angle = (s.motor_angle + motorOmega * jamFactor * dt) % (2 * Math.PI);
    s.pcp_angle = (s.pcp_angle + pcpOmega * jamFactor * dt) % (2 * Math.PI);
    s.auger_angle = (s.auger_angle + pcpOmega * 1.15 * jamFactor * dt) % (2 * Math.PI);
    s.mixer_angle = (s.mixer_angle + mixerOmega * dt) % (2 * Math.PI);

    const idealFlow = pcpRpm * this.CAVITY_DISP_L_PER_REV * jamFactor;
    const feedFactor = effectiveHopper < 0.15 ? Math.min(1.0, effectiveHopper / 0.15) : 1.0;

    let airFactor = 1.0;
    if (p.fault === "air_pocket") {
      const pulse = 0.5 + 0.5 * Math.sin(s.t * 4.5 + 0.7 * Math.sin(s.t * 1.9));
      airFactor = 0.25 + 0.75 * pulse;
    }

    const restrictionGain = 1.0 + 18.0 * Math.pow(restriction, 3.2);
    const actigelFactor = 0.85 + 0.35 * (p.actigel_dose ?? 0.5);
    const viscosityFactor = Math.max(0.2, (p.viscosity_pas / 35.0) * actigelFactor);
    const targetPressure = 0.22 * idealFlow * feedFactor * airFactor * viscosityFactor * restrictionGain;

    const slipCoeff = (0.04 + 0.85 * Math.pow(wear, 1.6)) / Math.max(0.3, viscosityFactor);
    const netFlow = Math.max(0, idealFlow * feedFactor * airFactor - slipCoeff * s.pressure_bar * 0.35);

    s.pressure_bar += ((targetPressure - s.pressure_bar) / 0.25) * dt;
    s.pressure_bar = Math.max(0, Math.min(45, s.pressure_bar));

    s.ideal_flow_lpm = idealFlow;
    s.flow_lpm = netFlow;
    s.vol_efficiency = idealFlow > 1e-4 ? (netFlow / idealFlow) * 100 : 100;
    s.air_bubble_factor = airFactor * feedFactor;

    const sealFriction = p.rpm > 0.5 ? 2.4 : 0;
    const dryFriction = p.rpm > 0.5 ? 9.5 * (1 - feedFactor) : 0;
    const viscousDrag = 0.08 * viscosityFactor * pcpRpm + 0.008 * viscosityFactor * (p.mixer_rpm ?? 375);
    const hydraulicTorque = (1.35 * s.pressure_bar) / Math.max(1.0, p.gear_ratio / 4.0);
    const jamTorque = p.fault === "auger_jam" && p.rpm > 1 ? 34 + 6 * Math.sin(s.t * 18) : 0;
    const chatter = p.fault === "air_pocket" ? 3.5 * (1 - airFactor) : 0;

    s.torque_nm = sealFriction + dryFriction + viscousDrag + hydraulicTorque + jamTorque + chatter;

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
        alarm: this.state.alarm,
      },
    };
  }
}
