import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { PARTS_CATALOG } from "./partsCatalog.js";

/**
 * Creates a helical screw mesh (used for the Feed Auger, PCP Rotor, and Mixer Auger).
 */
function createHelixMesh({
  length = 0.4,
  coreRadius = 0.022,
  flightRadius = 0.055,
  turns = 4.0,
  eccentricity = 0.0,
  material,
  radialSegments = 10,
  tubularSegments = 96,
}) {
  const group = new THREE.Group();

  // Core shaft
  const coreGeo = new THREE.CylinderGeometry(coreRadius, coreRadius, length, 20);
  coreGeo.rotateZ(Math.PI / 2);
  const coreMesh = new THREE.Mesh(coreGeo, material);
  coreMesh.position.x = eccentricity;
  group.add(coreMesh);

  // Helical flight / lobe path along X
  const points = [];
  for (let i = 0; i <= tubularSegments; i++) {
    const u = i / tubularSegments;
    const x = (u - 0.5) * length;
    const theta = u * turns * Math.PI * 2;
    const r = flightRadius;
    points.push(new THREE.Vector3(x, Math.cos(theta) * r + eccentricity, Math.sin(theta) * r));
  }
  const curve = new THREE.CatmullRomCurve3(points);
  const tubeGeo = new THREE.TubeGeometry(curve, tubularSegments, coreRadius * 0.55, radialSegments, false);
  const tubeMesh = new THREE.Mesh(tubeGeo, material);
  group.add(tubeMesh);

  return group;
}

/**
 * Creates a detailed hinged stainless tri-clamp ring with twin wingnut T-bolts.
 */
function createClampRing(radius, mat, doubleWingnut = true) {
  const g = new THREE.Group();
  const ring = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.015, 12, 28), mat);
  ring.rotation.y = Math.PI / 2;
  g.add(ring);

  // Hinge block (back/top)
  const hinge = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.042, 0.032), mat);
  hinge.position.set(0, 0, -(radius + 0.012));
  g.add(hinge);

  // Latch lug + swing-bolt + wingnut(s)
  const latch = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.052, 0.038), mat);
  latch.position.set(0, 0, radius + 0.014);
  g.add(latch);

  const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.075, 10), mat);
  bolt.rotation.z = Math.PI / 2;
  bolt.position.set(0.025, 0, radius + 0.024);
  g.add(bolt);

  const wing1 = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.038, 0.014), mat);
  wing1.position.set(0.05, 0.014, radius + 0.024);
  g.add(wing1);

  if (doubleWingnut) {
    const wing2 = wing1.clone();
    wing2.position.set(0.065, -0.012, radius + 0.024);
    g.add(wing2);
  }
  return g;
}

export class EAxisViewport {
  constructor(container, onSelectPart) {
    this.container = container;
    this.onSelectPart = onSelectPart;
    this.parts = new Map(); // key -> { group, homePos, explodeVec, meshes, factor }
    this.partStageTargets = new Map(); // key -> 0 (installed) or 1 (removed/staged)
    this.assemblyMode = false;
    this.xray = true;
    this.showPlugs = true;
    this.explodeTarget = 0;
    this.explodeCurrent = 0;
    this.selectedKey = null;
    this.extrudeDrops = [];
    this.flowPlugs = [];
    this.rockChunks = [];
    this.actigelDrops = [];
    this.simState = {
      motor_angle: 0,
      pcp_angle: 0,
      auger_angle: 0,
      mixer_angle: 0,
      flow_lpm: 0,
      pressure_bar: 0,
      stator_temp_c: 28,
      air_bubble_factor: 1,
      mixer_plug_level: 0,
      slump_index: 1.0,
      alarm: "NORMAL",
    };
    this.actigelDose = 0.5;
    this.materialType = "standard";

    this._initScene();
    this._buildMachine();
    this._bindEvents();
    this._animate();
  }

  _initScene() {
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 540;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b111b);

    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.05, 30);
    this.camera.position.set(-0.15, 0.95, 2.65);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.target.set(-0.12, 0.05, 0.08);

    // Lighting
    this.scene.add(new THREE.AmbientLight(0xdbeafe, 0.75));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
    keyLight.position.set(2.5, 4.0, 3.0);
    keyLight.castShadow = true;
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.65);
    rimLight.position.set(-2.5, 1.5, -2.0);
    this.scene.add(rimLight);

    // Floor & grid
    const grid = new THREE.GridHelper(5, 24, 0x334155, 0x1e293b);
    grid.position.y = -0.45;
    this.scene.add(grid);

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
  }

  _registerPart(key, group) {
    const cfg = PARTS_CATALOG[key];
    const homePos = group.position.clone();
    const explodeVec = new THREE.Vector3(...(cfg?.explode || [0, 0, 0]));
    const meshes = [];
    group.traverse((obj) => {
      if (obj.isMesh) {
        obj.userData.partKey = key;
        obj.castShadow = true;
        obj.receiveShadow = true;
        meshes.push(obj);
      }
    });
    this.scene.add(group);
    this.parts.set(key, { group, homePos, explodeVec, meshes, currentFactor: 0 });
    this.partStageTargets.set(key, 0);
  }

  _buildMachine() {
    // Shared materials
    this.mats = {
      frame: new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        roughness: 0.55,
        metalness: 0.15,
        transparent: true,
        opacity: 0.35,
      }),
      motor: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.5 }),
      steel: new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.28, metalness: 0.85 }),
      housingSteel: new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.32,
        metalness: 0.78,
        transparent: true,
        opacity: 0.42,
      }),
      redCollar: new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.4, metalness: 0.2 }),
      blueStator: new THREE.MeshStandardMaterial({
        color: 0x1d4ed8,
        roughness: 0.35,
        metalness: 0.15,
        transparent: true,
        opacity: 0.45,
      }),
      hose: new THREE.MeshStandardMaterial({
        color: 0x111827,
        roughness: 0.85,
        metalness: 0.05,
        transparent: true,
        opacity: 0.55,
      }),
      augerMetal: new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.22, metalness: 0.9 }),
      pcpRotorMetal: new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.22, metalness: 0.85 }),
      concrete: new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.9, metalness: 0.0 }),
      brass: new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.35, metalness: 0.8 }),
      actigelTube: new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.3, transparent: true, opacity: 0.85 }),
      actigelFluid: new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x0891b2, emissiveIntensity: 0.6 }),
      sensorLed: new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x10b981, emissiveIntensity: 0.9 }),
    };

    // 1. Protective White Frame + Back Linear Guide Rail
    const frameGroup = new THREE.Group();
    const backWall = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.72, 0.04), this.mats.frame);
    backWall.position.set(0.08, -0.02, -0.24);
    const guideRail = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.08, 0.03), this.mats.steel);
    guideRail.position.set(0.02, 0.16, -0.21);
    const topHood = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.05, 0.48), this.mats.frame);
    topHood.position.set(0.08, 0.35, -0.02);
    const baseTray = new THREE.Mesh(new THREE.BoxGeometry(2.15, 0.04, 0.56), this.mats.frame);
    baseTray.position.set(0.08, -0.38, 0.02);
    frameGroup.add(backWall, guideRail, topHood, baseTray);
    this._registerPart("frame", frameGroup);

    // 2. Servo Motor & Gearbox (Lower Left)
    const motorGroup = new THREE.Group();
    motorGroup.position.set(-0.68, -0.18, 0);
    const motorBody = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.2, 0.2), this.mats.motor);
    const gearbox = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.17, 0.17), this.mats.steel);
    gearbox.position.x = 0.24;
    this.motorShaft = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.04, 0.04), this.mats.augerMetal);
    this.motorShaft.position.x = 0.34;
    motorGroup.add(motorBody, gearbox, this.motorShaft);
    this._registerPart("motor_gearbox", motorGroup);

    // 3. Red Elastomeric Coupling
    const couplingGroup = new THREE.Group();
    couplingGroup.position.set(-0.22, -0.18, 0);
    this.couplingSpin = new THREE.Group();
    const hubL = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.055, 20), this.mats.steel);
    hubL.rotation.z = Math.PI / 2;
    hubL.position.x = -0.045;
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.05, 20), this.mats.redCollar);
    collar.rotation.z = Math.PI / 2;
    const hubR = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.055, 20), this.mats.steel);
    hubR.rotation.z = Math.PI / 2;
    hubR.position.x = 0.045;
    // Keyway stripe so rotation is unmistakable
    const keyMarker = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.015, 0.145), this.mats.augerMetal);
    this.couplingSpin.add(hubL, collar, hubR, keyMarker);
    couplingGroup.add(this.couplingSpin);
    this._registerPart("coupling", couplingGroup);

    // 4. Bearing & Seal Support Block + Red Quick-Lock Handle
    const bearingGroup = new THREE.Group();
    bearingGroup.position.set(0.05, -0.18, 0);
    const sealCyl = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.22, 24), this.mats.steel);
    sealCyl.rotation.z = Math.PI / 2;
    const ped1 = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.18, 0.16), this.mats.steel);
    ped1.position.set(-0.07, -0.09, 0);
    const ped2 = ped1.clone();
    ped2.position.x = 0.07;
    const lockSlider = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.05, 0.05), this.mats.steel);
    lockSlider.position.set(0, -0.05, 0.11);
    const redHandle = new THREE.Mesh(new THREE.SphereGeometry(0.024, 12, 12), this.mats.redCollar);
    redHandle.position.set(0.11, -0.06, 0.12);
    this.driveShaft = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.036, 0.036), this.mats.augerMetal);
    this.driveShaft.position.x = 0.08;
    bearingGroup.add(sealCyl, ped1, ped2, lockSlider, redHandle, this.driveShaft);
    this._registerPart("bearing_block", bearingGroup);

    // 5. Inlet Material Hose & 90° Tri-Clamp Elbow (Upper Left)
    const elbowGroup = new THREE.Group();
    elbowGroup.position.set(-0.62, 0.15, 0.04);
    const elbowCurve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(0.06, 0, -0.04),
      new THREE.Vector3(-0.02, 0, 0.16),
      new THREE.Vector3(-0.22, -0.04, 0.24)
    );
    const elbowPipe = new THREE.Mesh(new THREE.TubeGeometry(elbowCurve, 24, 0.046, 16, false), this.mats.steel);
    const hoseCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.22, -0.04, 0.24),
      new THREE.Vector3(-0.46, -0.08, 0.31),
      new THREE.Vector3(-0.72, -0.02, 0.42),
      new THREE.Vector3(-0.88, 0.22, 0.48),
    ]);
    const hoseMesh = new THREE.Mesh(new THREE.TubeGeometry(hoseCurve, 28, 0.05, 16, false), this.mats.hose);
    const hoseBand = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.054, 0.025, 18), this.mats.steel);
    hoseBand.rotation.z = Math.PI / 2;
    hoseBand.position.set(-0.23, -0.04, 0.24);
    const clampElbow = createClampRing(0.056, this.mats.steel, true);
    clampElbow.position.set(0.04, 0, 0.02);
    clampElbow.rotation.y = Math.PI / 2;
    const hoseBand2 = hoseBand.clone();
    hoseBand2.position.set(-0.84, 0.19, 0.46);
    hoseBand2.rotation.z = 0.45;
    elbowGroup.add(elbowPipe, hoseMesh, hoseBand, hoseBand2, clampElbow);
    this._registerPart("hopper_elbow", elbowGroup);

    // 5b. Concrete Supply Hopper & Live Level Fill (feeds top of inlet hose)
    const hopperGroup = new THREE.Group();
    hopperGroup.position.set(-1.50, 0.37, 0.52);
    const hopperCone = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.055, 0.28, 24, 1, true),
      this.mats.housingSteel
    );
    hopperCone.position.y = 0.14;
    const hopperUpper = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 0.30, 24, 1, true),
      this.mats.housingSteel
    );
    hopperUpper.position.y = 0.43;
    const hopperRim = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.012, 10, 28), this.mats.steel);
    hopperRim.rotation.x = Math.PI / 2;
    hopperRim.position.y = 0.58;

    this.hopperFillMat = new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.9 });
    const fillGeo = new THREE.CylinderGeometry(0.215, 0.052, 0.48, 22);
    fillGeo.translate(0, 0.24, 0); // pivot at bottom throat so scaling Y drains downward cleanly
    this.hopperFillMesh = new THREE.Mesh(fillGeo, this.hopperFillMat);
    this.hopperFillMesh.position.y = 0.04;

    hopperGroup.add(hopperCone, hopperUpper, hopperRim, this.hopperFillMesh);
    this._registerPart("hopper_tank", hopperGroup);

    // 6. Stainless Hopper Body (Auger Housing) + Side Welded Collar
    const augerHousingGroup = new THREE.Group();
    augerHousingGroup.position.set(-0.44, 0.15, 0);
    const augerBarrel = new THREE.Mesh(
      new THREE.CylinderGeometry(0.115, 0.115, 0.44, 28, 1, true),
      this.mats.housingSteel
    );
    augerBarrel.rotation.z = Math.PI / 2;
    const sidePort = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.062, 0.055, 20), this.mats.steel);
    sidePort.rotation.x = Math.PI / 2;
    sidePort.position.set(-0.14, 0, 0.11);
    augerHousingGroup.add(augerBarrel, sidePort);
    this._registerPart("auger_housing", augerHousingGroup);

    // 6b. Hopper Hinged Clamps (Left open-hinge clamp & Right clamp collar)
    const hopperClampsGroup = new THREE.Group();
    hopperClampsGroup.position.set(-0.44, 0.15, 0);
    const hClampL = createClampRing(0.126, this.mats.steel, true);
    hClampL.position.x = -0.21;
    const hClampR = createClampRing(0.126, this.mats.steel, true);
    hClampR.position.x = 0.21;
    hopperClampsGroup.add(hClampL, hClampR);
    this._registerPart("hopper_clamps", hopperClampsGroup);

    // 7. Internal Cardan Shaft + U-Hook Interlocking with Hopper/PCP
    const augerGroup = new THREE.Group();
    augerGroup.position.set(-0.44, 0.15, 0);
    this.augerSpin = new THREE.Group();
    const cardanRod = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.36, 18), this.mats.augerMetal);
    cardanRod.rotation.z = Math.PI / 2;
    cardanRod.position.x = -0.02;
    const uJointHub = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.05, 18), this.mats.steel);
    uJointHub.rotation.z = Math.PI / 2;
    uJointHub.position.x = -0.19;
    // U-shaped clevis hook on the right end (matches photo)
    const hookBack = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.11, 0.045), this.mats.augerMetal);
    hookBack.position.x = 0.16;
    const hookArmTop = new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.028, 0.045), this.mats.augerMetal);
    hookArmTop.position.set(0.20, 0.041, 0);
    const hookArmBot = hookArmTop.clone();
    hookArmBot.position.set(0.20, -0.041, 0);
    this.augerSpin.add(cardanRod, uJointHub, hookBack, hookArmTop, hookArmBot);
    augerGroup.add(this.augerSpin);
    this._registerPart("auger", augerGroup);

    // 8. Blue PCP Stator Cartridge
    const statorGroup = new THREE.Group();
    statorGroup.position.set(0.02, 0.15, 0);
    const blueCyl = new THREE.Mesh(
      new THREE.CylinderGeometry(0.115, 0.115, 0.46, 28, 1, true),
      this.mats.blueStator
    );
    blueCyl.rotation.z = Math.PI / 2;
    statorGroup.add(blueCyl);
    this._registerPart("pcp_stator", statorGroup);

    // 8b. PCP Flange Clamps, Latches & Dual Tie Rods (matches photo flanges + tie rods)
    const pcpClampsGroup = new THREE.Group();
    pcpClampsGroup.position.set(0.02, 0.15, 0);
    const flangeL = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.27, 0.27), this.mats.steel);
    flangeL.position.x = -0.23;
    const flangeR = flangeL.clone();
    flangeR.position.x = 0.23;
    const pcpClampL = createClampRing(0.128, this.mats.steel, false);
    pcpClampL.position.x = -0.25;
    const pcpClampR = createClampRing(0.128, this.mats.steel, false);
    pcpClampR.position.x = 0.25;
    const tieRodFront = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.52, 12), this.mats.steel);
    tieRodFront.rotation.z = Math.PI / 2;
    tieRodFront.position.set(0, -0.115, 0.115);
    const tieRodBack = tieRodFront.clone();
    tieRodBack.position.set(0, 0.115, -0.115);
    const nutFL = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.025, 6), this.mats.augerMetal);
    nutFL.rotation.z = Math.PI / 2;
    nutFL.position.set(-0.26, -0.115, 0.115);
    const nutFR = nutFL.clone();
    nutFR.position.set(0.26, -0.115, 0.115);
    pcpClampsGroup.add(flangeL, flangeR, pcpClampL, pcpClampR, tieRodFront, tieRodBack, nutFL, nutFR);
    this._registerPart("pcp_clamps", pcpClampsGroup);

    // 9. Wavy Helical PCP Rotor + Pin Tang (Interlocks with U-Hook)
    const pcpRotorGroup = new THREE.Group();
    pcpRotorGroup.position.set(0.02, 0.15, 0);
    this.pcpRotorOrbit = new THREE.Group();
    const wavyPts = [];
    for (let i = 0; i <= 80; i++) {
      const u = i / 80;
      const x = (u - 0.5) * 0.42;
      const theta = u * 4.5 * Math.PI * 2;
      wavyPts.push(new THREE.Vector3(x, Math.cos(theta) * 0.032, Math.sin(theta) * 0.032));
    }
    const wavyGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(wavyPts), 80, 0.024, 14, false);
    this.pcpRotorMesh = new THREE.Group();
    this.pcpRotorMesh.add(new THREE.Mesh(wavyGeo, this.mats.pcpRotorMetal));
    const tangFlange = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.028, 0.04, 18), this.mats.augerMetal);
    tangFlange.rotation.z = Math.PI / 2;
    tangFlange.position.x = -0.22;
    const tangPinStub = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.055, 16), this.mats.augerMetal);
    tangPinStub.rotation.z = Math.PI / 2;
    tangPinStub.position.x = -0.25;
    this.pcpRotorMesh.add(tangFlange, tangPinStub);
    this.pcpRotorOrbit.add(this.pcpRotorMesh);
    pcpRotorGroup.add(this.pcpRotorOrbit);
    this._registerPart("pcp_rotor", pcpRotorGroup);

    // 10. Discharge Elbow / Tee Manifold (PCP -> Mixer)
    const manifoldGroup = new THREE.Group();
    manifoldGroup.position.set(0.36, 0.0, 0);
    const dropCurve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(-0.1, 0.15, 0),
      new THREE.Vector3(0.06, 0.15, 0),
      new THREE.Vector3(0.06, -0.18, 0)
    );
    const dropPipe = new THREE.Mesh(new THREE.TubeGeometry(dropCurve, 20, 0.062, 18, false), this.mats.steel);
    const teeCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.12, 22), this.mats.steel);
    teeCollar.rotation.z = Math.PI / 2;
    teeCollar.position.set(0.04, -0.18, 0);
    const manifoldClamp = createClampRing(0.09, this.mats.steel, true);
    manifoldClamp.position.set(-0.08, 0.15, 0);
    manifoldGroup.add(dropPipe, teeCollar, manifoldClamp);
    this._registerPart("manifold", manifoldGroup);

    // 11. Concrete Mixer Barrel & White Double-Arm End Latch (Lower Right)
    const mixerBarrelGroup = new THREE.Group();
    mixerBarrelGroup.position.set(0.68, -0.18, 0);
    const mixerTube = new THREE.Mesh(
      new THREE.CylinderGeometry(0.095, 0.095, 0.56, 26, 1, true),
      this.mats.housingSteel
    );
    mixerTube.rotation.z = Math.PI / 2;
    const endCap = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.055, 0.1, 24), this.mats.steel);
    endCap.rotation.z = Math.PI / 2;
    endCap.position.x = 0.32;
    const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.028, 0.09, 20), this.mats.motor);
    nozzle.rotation.z = Math.PI / 2;
    nozzle.position.x = 0.4;
    const latchArm = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.16, 0.025), this.mats.augerMetal);
    latchArm.position.set(0.24, 0.03, 0.1);
    latchArm.rotation.z = -0.35;
    const latchBar = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.24, 12), this.mats.motor);
    latchBar.rotation.z = Math.PI / 2 - 0.15;
    latchBar.position.set(0.11, 0.1, 0.09);
    mixerBarrelGroup.add(mixerTube, endCap, nozzle, latchArm, latchBar);
    this._registerPart("mixer_barrel", mixerBarrelGroup);

    // 12. Internal Mixer Auger / Paddles
    const mixerAugerGroup = new THREE.Group();
    mixerAugerGroup.position.set(0.68, -0.18, 0);
    this.mixerSpin = createHelixMesh({
      length: 0.52,
      coreRadius: 0.018,
      flightRadius: 0.072,
      turns: 5.0,
      material: this.mats.augerMetal,
    });
    mixerAugerGroup.add(this.mixerSpin);
    this._registerPart("mixer_auger", mixerAugerGroup);

    // 13. Mixer Top Pressure Sensor (on elbow entering mixer)
    const sensorGroup = new THREE.Group();
    sensorGroup.position.set(0.45, 0.13, 0.02);
    sensorGroup.rotation.z = -0.58;
    const hexBase = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.03, 6), this.mats.brass);
    const sensorBody = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.085, 18), this.mats.steel);
    sensorBody.position.y = 0.055;
    const sensorLedRing = new THREE.Mesh(new THREE.CylinderGeometry(0.027, 0.027, 0.014, 18), this.mats.sensorLed);
    sensorLedRing.position.y = 0.082;
    const sensorCap = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.024, 0.03, 16), this.mats.motor);
    sensorCap.position.y = 0.11;
    sensorGroup.add(hexBase, sensorBody, sensorLedRing, sensorCap);
    this._registerPart("pressure_sensor", sensorGroup);

    // 14. Acti-Gel Admixture Port & Dosing Line (right next to pressure sensor)
    const actigelGroup = new THREE.Group();
    actigelGroup.position.set(0.49, 0.03, 0.045);
    const injectorHex = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.045, 6), this.mats.steel);
    injectorHex.rotation.z = -0.52;
    const pushCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.014, 14), this.mats.redCollar);
    pushCollar.position.set(0.015, 0.026, 0);
    pushCollar.rotation.z = -0.52;
    const doseTubeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.018, 0.03, 0),
      new THREE.Vector3(0.06, 0.05, 0.04),
      new THREE.Vector3(0.11, -0.06, 0.08),
      new THREE.Vector3(0.06, -0.26, 0.12),
      new THREE.Vector3(-0.18, -0.40, 0.16),
    ]);
    this.actigelTubeCurve = doseTubeCurve;
    const doseTubeMesh = new THREE.Mesh(
      new THREE.TubeGeometry(doseTubeCurve, 28, 0.008, 10, false),
      this.mats.actigelTube
    );
    actigelGroup.add(injectorHex, pushCollar, doseTubeMesh);
    this._registerPart("actigel_port", actigelGroup);

    // Animated Acti-Gel droplets moving down the dosing tube into the mixer
    const actiGeo = new THREE.SphereGeometry(0.011, 10, 10);
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(actiGeo, this.mats.actigelFluid);
      m.visible = false;
      actigelGroup.add(m);
      this.actigelDrops.push({ mesh: m, phase: i / 6 });
    }

    // Internal Material Flow-Mimicking Plugs (Hopper Cone -> Inlet Hose -> U-Hook -> PCP -> Manifold -> Mixer)
    this.flowPath = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-1.50, 0.48, 0.52),  // Hopper cone throat
      new THREE.Vector3(-1.34, 0.20, 0.46),  // Upper inlet material hose
      new THREE.Vector3(-1.08, 0.08, 0.35),  // Lower inlet hose bend
      new THREE.Vector3(-0.62, 0.15, 0.04),  // 90 deg elbow entry
      new THREE.Vector3(-0.38, 0.15, 0.0),   // Hopper / U-hook chamber
      new THREE.Vector3(0.02, 0.15, 0.0),    // Blue PCP rotor-stator center
      new THREE.Vector3(0.32, 0.15, 0.0),    // PCP discharge
      new THREE.Vector3(0.42, 0.0, 0.0),     // Elbow drop (under pressure sensor & Acti-Gel)
      new THREE.Vector3(0.48, -0.18, 0.0),   // Mixer entry
      new THREE.Vector3(0.95, -0.18, 0.0),   // Mixer barrel
      new THREE.Vector3(1.08, -0.18, 0.0),   // Nozzle exit
    ]);
    // Translucent inner continuous mortar core inside inlet hose & pipes
    this.flowCoreMat = new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.32,
      roughness: 0.85,
    });
    this.flowCoreMesh = new THREE.Mesh(
      new THREE.TubeGeometry(this.flowPath, 72, 0.036, 12, false),
      this.flowCoreMat
    );
    this.scene.add(this.flowCoreMesh);
    const plugGeo = new THREE.SphereGeometry(0.032, 12, 12);
    plugGeo.scale(1.35, 0.88, 0.88);
    const rockGeo = new THREE.DodecahedronGeometry(0.017, 0);
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.95 });
    for (let i = 0; i < 26; i++) {
      const plugMat = this.mats.concrete.clone();
      const m = new THREE.Mesh(plugGeo, plugMat);
      m.visible = false;
      this.scene.add(m);
      this.flowPlugs.push({ mesh: m, phase: i / 26 });

      const rock = new THREE.Mesh(rockGeo, rockMat);
      rock.visible = false;
      this.scene.add(rock);
      this.rockChunks.push({ mesh: rock, phase: (i + 0.35) / 26, rotSpeed: (i % 3) + 1 });
    }

    // Progressive Mixer Plugging Core (builds up inside mixer barrel as Acti-Gel overdoses or rocks bridge)
    const plugCoreGeo = new THREE.CylinderGeometry(0.072, 0.082, 0.38, 18);
    plugCoreGeo.rotateZ(Math.PI / 2);
    this.mixerPlugMat = new THREE.MeshStandardMaterial({
      color: 0xd97706,
      emissive: 0x991b1b,
      emissiveIntensity: 0.25,
      roughness: 0.85,
      transparent: true,
      opacity: 0.0,
    });
    this.mixerPlugCore = new THREE.Mesh(plugCoreGeo, this.mixerPlugMat);
    this.mixerPlugCore.position.set(0.72, -0.18, 0);
    this.mixerPlugCore.visible = false;
    this.scene.add(this.mixerPlugCore);

    // Extruded Concrete Bead Stream (right of nozzle)
    const beadGeo = new THREE.SphereGeometry(0.026, 12, 12);
    for (let i = 0; i < 18; i++) {
      const m = new THREE.Mesh(beadGeo, this.mats.concrete.clone());
      m.visible = false;
      this.scene.add(m);
      this.extrudeDrops.push({ mesh: m, phase: i / 18 });
    }
  }

  setXray(enabled) {
    this.xray = enabled;
    const targets = [
      ["frame", enabled ? 0.25 : 0.95],
      ["hopper_tank", enabled ? 0.38 : 0.95],
      ["hopper_elbow", enabled ? 0.55 : 0.98],
      ["auger_housing", enabled ? 0.38 : 0.96],
      ["pcp_stator", enabled ? 0.42 : 0.96],
      ["mixer_barrel", enabled ? 0.38 : 0.96],
    ];
    for (const [key, opacity] of targets) {
      const entry = this.parts.get(key);
      if (!entry) continue;
      entry.meshes.forEach((m) => {
        if (m.material && m.material.transparent) {
          m.material.opacity = opacity;
        }
      });
    }
  }

  setHopperLevel(level) {
    this.hopperLevel = level;
  }

  setShowPlugs(enabled) {
    this.showPlugs = enabled;
  }

  setActigelDose(dose) {
    this.actigelDose = dose;
  }

  setMaterialType(type) {
    this.materialType = type;
  }

  setExplode(fraction) {
    this.assemblyMode = false;
    this.explodeTarget = Math.max(0, Math.min(1, fraction));
  }

  /**
   * Sets per-part staged offsets (0 = installed on machine, 1 = removed/staged for training).
   */
  setPartRemovedStates(removedKeysSet) {
    this.assemblyMode = true;
    this.parts.forEach((_, key) => {
      this.partStageTargets.set(key, removedKeysSet.has(key) ? 1 : 0);
    });
  }

  highlightStageParts(keys) {
    const keySet = new Set(keys);
    this.parts.forEach((entry, k) => {
      const isHit = keySet.has(k);
      entry.meshes.forEach((m) => {
        if (m.material && m.material.emissive) {
          if (!m.userData.uniqueMat) {
            m.material = m.material.clone();
            m.userData.uniqueMat = true;
          }
          m.material.emissive.setHex(isHit ? 0x2563eb : 0x000000);
          m.material.emissiveIntensity = isHit ? 0.6 : 0;
        }
      });
    });
  }

  selectPart(key) {
    this.selectedKey = key;
    this.parts.forEach((entry, k) => {
      const isSelected = k === key;
      entry.meshes.forEach((m) => {
        if (m.material && m.material.emissive) {
          // Clone material once if shared so highlighting is per-part
          if (!m.userData.uniqueMat) {
            m.material = m.material.clone();
            m.userData.uniqueMat = true;
          }
          m.material.emissive.setHex(isSelected ? 0x2563eb : 0x000000);
          m.material.emissiveIntensity = isSelected ? 0.65 : 0;
        }
      });
    });
  }

  updateSimState(st) {
    this.simState = st;
  }

  resetCamera() {
    this.camera.position.set(-0.15, 0.95, 2.65);
    this.controls.target.set(-0.12, 0.05, 0.08);
    this.controls.update();
  }

  _bindEvents() {
    this._onResize = () => {
      const w = this.container.clientWidth || 800;
      const h = this.container.clientHeight || 540;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    window.addEventListener("resize", this._onResize);

    let downX = 0;
    let downY = 0;
    this.renderer.domElement.addEventListener("pointerdown", (ev) => {
      downX = ev.clientX;
      downY = ev.clientY;
    });
    this.renderer.domElement.addEventListener("pointerup", (ev) => {
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 5) return;
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const allMeshes = [];
      this.parts.forEach((entry) => allMeshes.push(...entry.meshes));
      const hits = this.raycaster.intersectObjects(allMeshes, false);
      if (hits.length > 0) {
        const key = hits[0].object.userData.partKey;
        if (key) {
          this.selectPart(key);
          this.onSelectPart?.(key);
        }
      }
    });
  }

  _animate() {
    requestAnimationFrame(() => this._animate());

    // Smooth exploded-view OR per-part assembly/disassembly interpolation
    this.explodeCurrent += (this.explodeTarget - this.explodeCurrent) * 0.14;
    let maxFactor = this.explodeCurrent;
    this.parts.forEach((entry, key) => {
      const target = this.assemblyMode ? (this.partStageTargets.get(key) ?? 0) : this.explodeTarget;
      entry.currentFactor += (target - entry.currentFactor) * 0.14;
      if (entry.currentFactor > maxFactor) maxFactor = entry.currentFactor;
      entry.group.position
        .copy(entry.homePos)
        .addScaledVector(entry.explodeVec, entry.currentFactor);
    });
    this._activeExplodeMax = maxFactor;

    const st = this.simState;
    // Rotate drive & internal components
    this.motorShaft.rotation.x = st.motor_angle;
    this.couplingSpin.rotation.x = st.pcp_angle;
    this.driveShaft.rotation.x = st.pcp_angle;
    this.augerSpin.rotation.x = st.auger_angle;
    this.mixerSpin.rotation.x = st.mixer_angle;

    // Eccentric helical motion of PCP rotor inside double-helix stator
    const ecc = 0.018;
    this.pcpRotorOrbit.position.y = Math.cos(-st.pcp_angle) * ecc;
    this.pcpRotorOrbit.position.z = Math.sin(-st.pcp_angle) * ecc;
    this.pcpRotorMesh.rotation.x = st.pcp_angle;

    // Visual stator heat tint when dry-running
    const heatNorm = Math.max(0, Math.min(1, (st.stator_temp_c - 30) / 65));
    const statorEntry = this.parts.get("pcp_stator");
    if (statorEntry) {
      const cyl = statorEntry.meshes[0];
      if (cyl && cyl.material) {
        cyl.material.color.setRGB(0.11 + 0.85 * heatNorm, 0.31 - 0.18 * heatNorm, 0.85 - 0.7 * heatNorm);
      }
    }

    // Pressure sensor LED status color
    const pBar = st.pressure_bar || 0;
    if (pBar >= 26) {
      this.mats.sensorLed.color.setHex(0xef4444);
      this.mats.sensorLed.emissive.setHex(0xef4444);
    } else if (pBar >= 16) {
      this.mats.sensorLed.color.setHex(0xf59e0b);
      this.mats.sensorLed.emissive.setHex(0xf59e0b);
    } else {
      this.mats.sensorLed.color.setHex(0x10b981);
      this.mats.sensorLed.emissive.setHex(0x10b981);
    }

    // Acti-Gel dosing pulses traveling up the injection tube into the mixer
    const doseSpeed = this.actigelDose > 0.02 && st.flow_lpm > 0.05 ? 0.008 + 0.022 * this.actigelDose : 0;
    this.actigelDrops.forEach((d) => {
      if (doseSpeed > 0 && this.showPlugs) {
        // Move from supply end (u=1) into mixer check-valve (u=0)
        d.phase = (d.phase - doseSpeed + 1.0) % 1.0;
        d.mesh.visible = true;
        const scale = 0.75 + 0.9 * this.actigelDose;
        d.mesh.scale.setScalar(scale);
        d.mesh.position.copy(this.actigelTubeCurve.getPoint(d.phase));
      } else {
        d.mesh.visible = false;
      }
    });

    const expMax = this._activeExplodeMax ?? this.explodeCurrent;

    // Progressive Mixer Plugging Core inside mixer barrel
    const plugLvl = st.mixer_plug_level || 0;
    if (plugLvl > 0.06 && expMax < 0.35) {
      this.mixerPlugCore.visible = true;
      const radialScale = 0.35 + 0.72 * plugLvl;
      this.mixerPlugCore.scale.set(0.55 + 0.45 * plugLvl, radialScale, radialScale);
      this.mixerPlugMat.opacity = Math.min(0.85, plugLvl * 0.92);
      this.mixerPlugMat.emissiveIntensity = 0.2 + 0.8 * plugLvl;
    } else {
      this.mixerPlugCore.visible = false;
    }

    // Material base tint
    const baseColors = {
      standard: [0.60, 0.63, 0.66],
      wet: [0.66, 0.71, 0.76],
      dry: [0.72, 0.69, 0.60],
      rocks: [0.54, 0.56, 0.58],
      fiber: [0.46, 0.49, 0.54],
    };
    const [br, bg, bb] = baseColors[this.materialType] || baseColors.standard;

    // Live Hopper Fill Level Visuals (drains down into cone; turns amber when starving <28%)
    const hLvl = Math.max(0, Math.min(1, this.hopperLevel ?? 0.85));
    if (this.hopperFillMesh) {
      if (hLvl <= 0.02) {
        this.hopperFillMesh.visible = false;
      } else {
        this.hopperFillMesh.visible = true;
        const radScale = 0.45 + 0.55 * Math.min(1, hLvl / 0.35);
        this.hopperFillMesh.scale.set(radScale, hLvl, radScale);
        if (hLvl < 0.28) {
          this.hopperFillMat.color.setRGB(0.88, 0.65, 0.28); // low-level warning tint
        } else {
          this.hopperFillMat.color.setRGB(br, bg, bb);
        }
      }
    }

    // Internal Continuous Flow Core Ribbon
    if (this.flowCoreMesh) {
      const coreVis = this.showPlugs && expMax < 0.35 && hLvl > 0.02 && st.air_bubble_factor > 0.08;
      this.flowCoreMesh.visible = coreVis;
      if (coreVis) {
        this.flowCoreMat.opacity = 0.1 + 0.26 * Math.min(1, hLvl / 0.35) * st.air_bubble_factor;
        this.flowCoreMat.color.setRGB(br, bg, bb);
      }
    }

    // Internal Material Flow-Mimicking Plugs
    const flowNorm = Math.min(1.5, st.flow_lpm / 5.5);
    const isClogged = (pBar >= 24 && flowNorm < 0.2) || plugLvl > 0.65;
    const hasMaterial = st.air_bubble_factor > 0.08;
    const plugStep = isClogged ? 0.0005 : 0.0045 * flowNorm;

    this.flowPlugs.forEach((p, idx) => {
      const rock = this.rockChunks[idx];
      if (!this.showPlugs || !hasMaterial || (flowNorm <= 0.02 && !isClogged) || expMax > 0.35) {
        p.mesh.visible = false;
        if (rock) rock.mesh.visible = false;
        return;
      }
      if (plugStep > 0) {
        // Downstream of mixer (u > 0.62) slows down more as mixer plugs up
        const localStep = p.phase > 0.62 ? plugStep * Math.max(0.08, 1.0 - plugLvl) : plugStep;
        p.phase = (p.phase + localStep) % 1.0;
      }
      const u = p.phase;
      const showBubble = st.air_bubble_factor < 0.55 && idx % 3 === 0;
      p.mesh.visible = !showBubble;

      const pt = this.flowPath.getPoint(u);
      // Add subtle helical progression inside PCP stator (u in 0.36..0.56)
      if (u > 0.36 && u < 0.56) {
        const spiral = u * 26.0 + st.pcp_angle;
        pt.y += Math.cos(spiral) * 0.022;
        pt.z += Math.sin(spiral) * 0.022;
      }
      p.mesh.position.copy(pt);

      // Plug swelling/stiffening after passing Acti-Gel port (u > 0.62)
      const stiffScale = u > 0.62 ? 0.85 + 0.55 * Math.max(this.actigelDose, plugLvl) : 1.0;
      p.mesh.scale.setScalar(stiffScale);

      if ((isClogged || plugLvl > 0.45) && u > 0.60) {
        p.mesh.material.color.setRGB(0.88, 0.32 - 0.18 * plugLvl, 0.14);
      } else if (u > 0.62 && this.actigelDose > 0.1) {
        // Acti-Gel enriches/darkens cohesive paste downstream of injection port
        p.mesh.material.color.setRGB(
          Math.max(0.25, br - 0.16 * this.actigelDose),
          Math.max(0.28, bg - 0.06 * this.actigelDose),
          Math.min(0.85, bb + 0.08 * this.actigelDose)
        );
      } else {
        p.mesh.material.color.setRGB(br, bg, bb);
      }

      // Show coarse aggregate rock chunks riding in material when "rocks" is selected
      if (rock && this.materialType === "rocks" && p.mesh.visible) {
        rock.mesh.visible = true;
        rock.mesh.position.copy(pt).add(new THREE.Vector3(0.012, 0.015, 0.015));
        rock.mesh.rotation.x += 0.03 * rock.rotSpeed;
        rock.mesh.rotation.y += 0.02 * rock.rotSpeed;
      } else if (rock) {
        rock.mesh.visible = false;
      }
    });

    // Extruded concrete flow particles exiting nozzle (reflect slump vs stiffness/plugging!)
    const nozzleX = 1.12 + this.explodeCurrent * 0.45;
    const nozzleY = -0.18 - this.explodeCurrent * 0.25;
    const slump = st.slump_index ?? 1.0;
    this.extrudeDrops.forEach((d, idx) => {
      if (flowNorm > 0.05) {
        d.phase = (d.phase + 0.008 * flowNorm) % 1.0;
        const showBubble = (st.air_bubble_factor < 0.55 || plugLvl > 0.6) && idx % 3 === 0;
        d.mesh.visible = !showBubble;
        // High slump (wet / low Acti-Gel) drops faster and flattens; stiff/high Acti-Gel holds firm bead
        const dropFactor = 0.14 + 0.22 * slump;
        d.mesh.position.set(
          nozzleX + d.phase * 0.55,
          nozzleY - dropFactor * d.phase * d.phase,
          0
        );
        if (slump > 1.15) {
          d.mesh.scale.set(1.35, 0.55, 1.35); // runny flattened puddle
        } else if (plugLvl > 0.55) {
          d.mesh.scale.set(0.7, 0.7, 0.7); // choked/broken clumps
        } else {
          d.mesh.scale.set(1.15, 0.95, 1.05); // firm print bead
        }
        d.mesh.material.color.setRGB(
          Math.max(0.25, br - 0.15 * this.actigelDose),
          Math.max(0.28, bg - 0.05 * this.actigelDose),
          Math.min(0.85, bb + 0.08 * this.actigelDose)
        );
      } else {
        d.mesh.visible = false;
      }
    });

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
