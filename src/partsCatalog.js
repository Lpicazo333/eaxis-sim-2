/**
 * Metadata and teardown sequence for every sub-assembly of the E-Axis PCP unit.
 * Keys match the 3D group names so real CAD meshes (.GLB/.STL) can swap in 1:1 later.
 */

export const PARTS_CATALOG = {
  frame: {
    name: "Protective Frame & Drip Tray",
    role: "Structural enclosure supporting upper material path and lower servo drivetrain.",
    check: "Verify tray drainage is clear and all frame mounting bolts are tight.",
    explode: [0, 0.35, -0.45],
  },
  motor_gearbox: {
    name: "Beckhoff Servo Motor & Gearbox",
    role: "Drives the concrete mixer at 350–400 RPM through a planetary gearbox and jaw coupling.",
    check: "Verify LOTO (Lockout/Tagout) before inspection; check encoder cable, flange bolts, and red lock clamp.",
    explode: [-0.55, -0.25, 0],
  },
  coupling: {
    name: "Elastomeric Drive Coupling (Red Collar)",
    role: "Transmits torque while accommodating slight shaft misalignment and damping shock.",
    check: "Inspect red elastomer spider for cracking, shear wear, or axial play.",
    explode: [-0.25, -0.35, 0.25],
  },
  bearing_block: {
    name: "Bearing & Mechanical Seal Block",
    role: "Supports radial/axial shaft loads and prevents mortar ingress into the drive end.",
    check: "Check seal weep-hole for slurry leakage; verify pillow-block alignment shims.",
    explode: [0.05, -0.38, 0.2],
  },
  hopper_elbow: {
    name: "Inlet Material Hose & 90° Stainless Elbow",
    role: "Delivers wet concrete mortar from the hopper into the stainless inlet chamber and U-hook drive zone.",
    check: "Release tri-clamp, flush hose and elbow free of cured mortar, inspect silicone gasket and hose clamp.",
    explode: [-0.55, 0.35, 0.48],
  },
  auger_housing: {
    name: "Stainless Auger Barrel & Tri-Clamps",
    role: "Encloses the feeding auger and connects to the blue PCP stator via hinged clamps.",
    check: "Check clamp hinge pins and bevel seats for mortar buildup before re-clamping.",
    explode: [-0.28, 0.38, 0],
  },
  auger: {
    name: "Hopper Cardan Shaft & U-Hook Interlock",
    role: "Transfers rotation through the hopper inlet via a U-shaped clevis hook that interlocks with the PCP rotor tang.",
    check: "Confirm U-hook clevis and pin-hole tang seat cleanly without side-load or dried mortar buildup.",
    explode: [-0.35, 0.62, 0.22],
  },
  pcp_stator: {
    name: "Blue PCP Elastomer Stator Cartridge",
    role: "Double-helix elastomer sleeve (PCM style) forming sealed progressive cavities with the wavy rotor.",
    check: "Never run dry! Inspect inner rubber lobes for swelling, tearing, or heat glazing.",
    explode: [0.05, 0.42, 0],
  },
  pcp_rotor: {
    name: "Wavy Helical PCP Rotor & Pin Tang",
    role: "Single-lobe sinusoidal rotor that interlocks into the hopper U-hook and orbits eccentrically inside the blue stator.",
    check: "Inspect the left-end pin-hole tang for slot wear and check chrome surface for scoring.",
    explode: [0.05, 0.68, 0.24],
  },
  manifold: {
    name: "PCP Discharge Elbow & Tie Rod",
    role: "Routes pressurized mortar from the PCP outlet downward into the mixer barrel.",
    check: "Confirm tie rod tension and downstream pressure port cleanliness.",
    explode: [0.38, 0.36, 0],
  },
  mixer_barrel: {
    name: "Concrete Mixer Barrel & End Latch",
    role: "Homogenizes pumped mortar prior to extrusion through the right-hand nozzle.",
    check: "Unlatch end cap after shift to flush residual concrete before initial set.",
    explode: [0.45, -0.25, 0],
  },
  mixer_auger: {
    name: "Internal Mixer Paddles / Extrusion Auger",
    role: "Agitates concrete + Acti-Gel at 350–400 RPM and extrudes through the exit nozzle.",
    check: "Inspect paddle clearance and shaft seal on the discharge end.",
    explode: [0.82, -0.25, 0.2],
  },
  pressure_sensor: {
    name: "Mixer Top Pressure Transducer",
    role: "Monitors live concrete pressure on top of the mixer barrel to detect nozzle clogs or air pockets.",
    check: "Keep diaphragm face clean of hardened mortar; verify 4–20 mA / EtherCAT signal zero at idle.",
    explode: [0.45, 0.28, 0.15],
  },
  actigel_port: {
    name: "Acti-Gel Admixture Injection Port & Line",
    role: "Introduces Acti-Gel directly into the top of the mixer right next to the pressure sensor to tune yield stress & buildability.",
    check: "Verify check-valve opens cleanly and dosing line is free of dried gel buildup.",
    explode: [0.58, 0.34, -0.1],
  },
};

export const MAINTENANCE_STEPS = [
  {
    id: 1,
    title: "1. Lockout Servo Drive (LOTO)",
    partKey: "motor_gearbox",
    detail: "Command 0 RPM, engage drive safety disable, and verify zero shaft rotation.",
  },
  {
    id: 2,
    title: "2. Release Hopper Elbow & Hose",
    partKey: "hopper_elbow",
    detail: "Undo front tri-clamp on stainless elbow, detach hopper hose, and inspect gasket.",
  },
  {
    id: 3,
    title: "3. Unhook Cardan Shaft from PCP Tang",
    partKey: "auger",
    detail: "Unclamp stainless barrel and disengage the U-shaped hopper hook from the PCP rotor tang.",
  },
  {
    id: 4,
    title: "4. Inspect Red Coupling & Seal Block",
    partKey: "coupling",
    detail: "Check red elastomer coupling and bearing seal block for backlash or slurry weep.",
  },
  {
    id: 5,
    title: "5. Extract Blue PCP Stator & Rotor",
    partKey: "pcp_stator",
    detail: "Release stator hinged clamps, slide off blue stator, and inspect helical rotor.",
  },
  {
    id: 6,
    title: "6. Open Mixer End-Latch & Flush",
    partKey: "mixer_barrel",
    detail: "Open right-end latch, pull mixer paddles, and wash concrete residue thoroughly.",
  },
];
