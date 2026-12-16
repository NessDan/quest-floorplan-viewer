import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { getSharedTexturePack, inToM } from './materials';

export interface StudioEnvironmentHandle {
  /** Switches between sunlit desktop/VR architectural exterior vs transparent Quest AR passthrough */
  setXrPassthroughMode: (isAr: boolean) => void;
  /** Shows or hides the exterior walkout patio/lawn/landscaping (e.g. for custom 2D images or AR wall-hide preview) */
  setExteriorGroundVisible: (visible: boolean) => void;
  dispose: () => void;
}

/**
 * Builds a procedural PMREM RoomEnvironment IBL, warm architectural sunlight + interior fill rig,
 * sunlit sky gradient dome, and landscaped walkout patio & lawn outside the West/South glass.
 * Zero external `.hdr` network fetches required.
 */
export function createStudioEnvironment(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
): StudioEnvironmentHandle {
  const disposablesGeo: THREE.BufferGeometry[] = [];
  const disposablesMat: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposablesGeo.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposablesMat.push(m);
    return m;
  };

  // 1. Procedural PMREM IBL Environment (makes quartz, brushed steel, low-iron glass, brass, oak gleam!)
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const roomEnv = new RoomEnvironment();
  const envRT = pmrem.fromScene(roomEnv, 0.04);
  roomEnv.dispose();
  pmrem.dispose();

  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.72;

  const skyFallbackBg = new THREE.Color(0xc8daea);
  const desktopFog = new THREE.Fog(0xd8e4ef, 28, 86);
  scene.background = skyFallbackBg;
  scene.fog = desktopFog;

  // 2. Architectural Lighting Rig (active in Desktop, VR, and AR Passthrough)
  const lightsGroup = new THREE.Group();
  lightsGroup.name = 'StudioLights';

  // Cool sky dome + warm interior floor bounce
  const hemiLight = new THREE.HemisphereLight(0xe4effa, 0x9b8a74, 0.78);
  hemiLight.position.set(0, 12, 0);
  lightsGroup.add(hemiLight);

  // Primary SW Afternoon Daylight Sun pouring cleanly through the West Walkout & 4 South Windows
  const centerX = inToM(667.82 * 0.5); // ~8.48m
  const centerZ = inToM(661.82 * 0.5); // ~8.40m
  const sunLight = new THREE.DirectionalLight(0xfff4e0, 1.85);
  sunLight.position.set(centerX - 14, 19, centerZ + 17);
  sunLight.target.position.set(centerX, 0.6, centerZ);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 2;
  sunLight.shadow.camera.far = 52;
  const shadowSpan = 13.5;
  sunLight.shadow.camera.left = -shadowSpan;
  sunLight.shadow.camera.right = shadowSpan;
  sunLight.shadow.camera.top = shadowSpan;
  sunLight.shadow.camera.bottom = -shadowSpan;
  sunLight.shadow.bias = -0.00035;
  sunLight.shadow.normalBias = 0.022;
  sunLight.shadow.radius = 2.4;
  lightsGroup.add(sunLight, sunLight.target);

  // Soft NE Cool Architectural Fill so interior north/east rooms stay sculpted & readable
  const fillLight = new THREE.DirectionalLight(0xd2e1f5, 0.56);
  fillLight.position.set(centerX + 16, 14, centerZ - 13);
  fillLight.target.position.set(centerX, 0.5, centerZ);
  lightsGroup.add(fillLight, fillLight.target);

  // Subtle Warm 3000K Interior Bounce Lights (zero shadow cost, great warmth in Walk / VR)
  const warmWest = new THREE.PointLight(0xffe9c8, 1.1, 14, 1.4);
  warmWest.position.set(inToM(145), inToM(92), inToM(320));
  const warmEast = new THREE.PointLight(0xffe9c8, 0.95, 13, 1.4);
  warmEast.position.set(inToM(390), inToM(92), inToM(515));
  lightsGroup.add(warmWest, warmEast);

  scene.add(lightsGroup);

  // 3. Desktop & VR Backdrop: Sunlit Architectural Sky Dome + Walkout Patio & Landscaped Lawn
  const skyGroup = new THREE.Group();
  skyGroup.name = 'StudioSkyDome';

  const skyMat = trackMat(
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTopColor: { value: new THREE.Color(0x5280b2) },
        uMidColor: { value: new THREE.Color(0x9ec0de) },
        uHorizonColor: { value: new THREE.Color(0xe6edf4) },
        uGroundColor: { value: new THREE.Color(0xc5cfc2) },
        uSunDir: { value: new THREE.Vector3(-0.52, 0.55, 0.65).normalize() },
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTopColor;
        uniform vec3 uMidColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uGroundColor;
        uniform vec3 uSunDir;
        varying vec3 vWorldDir;
        void main() {
          vec3 d = normalize(vWorldDir);
          float h = d.y;
          vec3 col;
          if (h >= 0.0) {
            vec3 lower = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.28, h));
            col = mix(lower, uTopColor, smoothstep(0.22, 0.85, h));
          } else {
            col = mix(uHorizonColor, uGroundColor, smoothstep(0.0, -0.25, h));
          }
          float sunDot = max(dot(d, uSunDir), 0.0);
          col += vec3(1.0, 0.95, 0.82) * pow(sunDot, 28.0) * 0.28;
          col += vec3(1.0, 0.98, 0.90) * pow(sunDot, 180.0) * 0.45;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    }),
  );
  const skyDome = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(78, 32, 20)), skyMat);
  skyDome.position.set(centerX, 0, centerZ);
  skyGroup.add(skyDome);
  scene.add(skyGroup);

  // Exterior Walkout Patio & Landscaped Lawn (placed below the 6" slab at y=-0.165m to prevent any z-fighting!)
  const exteriorGroundGroup = new THREE.Group();
  exteriorGroundGroup.name = 'StudioExteriorGround';

  const maxAniso = renderer.capabilities.getMaxAnisotropy?.() ?? 8;
  const tex = getSharedTexturePack(maxAniso);

  const lawnMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: tex.lawnMap,
      bumpMap: tex.lawnBump,
      bumpScale: 0.015,
      roughness: 0.94,
      metalness: 0.0,
    }),
  );
  const lawnMesh = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(68, 48)), lawnMat);
  lawnMesh.rotation.x = -Math.PI * 0.5;
  lawnMesh.position.set(centerX - 3, -0.165, centerZ + 3);
  lawnMesh.receiveShadow = true;
  exteriorGroundGroup.add(lawnMesh);

  // Walkout concrete patio directly outside the West 6ft Sliding Glass Door (x < 0)
  const patioMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: tex.patioMap,
      bumpMap: tex.patioBump,
      bumpScale: 0.008,
      roughness: 0.82,
      metalness: 0.02,
    }),
  );
  const patioW = inToM(196); // ~5.0m wide outdoor deck/patio
  const patioD = inToM(260); // ~6.6m deep along walkout bumpout
  const patioH = 0.14;
  const patio = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(patioW, patioH, patioD)), patioMat);
  patio.position.set(-patioW * 0.5 - 0.02, -patioH * 0.5 - 0.018, inToM(558));
  patio.receiveShadow = true;
  exteriorGroundGroup.add(patio);

  // Crisp concrete patio border curb + gravel drainage strip along South Window wall
  const gravelMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x9b9890,
      roughness: 0.95,
      metalness: 0.0,
    }),
  );
  const southBed = new THREE.Mesh(
    trackGeo(new THREE.BoxGeometry(inToM(690), 0.06, inToM(34))),
    gravelMat,
  );
  southBed.position.set(centerX, -0.14, inToM(661.82 + 19));
  southBed.receiveShadow = true;
  exteriorGroundGroup.add(southBed);

  // Tasteful minimal architectural evergreen shrubs framing the West walkout lawn & South view
  const foliageDark = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x3b5932, roughness: 0.9, metalness: 0.0 }),
  );
  const foliageLight = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x4c6f3e, roughness: 0.88, metalness: 0.0 }),
  );
  const planterMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x4a4946, roughness: 0.72, metalness: 0.08 }),
  );

  // Two sleek architectural planters flanking the walkout patio
  const planterCoords: [number, number][] = [
    [-0.55, inToM(476)],
    [-0.55, inToM(644)],
  ];
  for (const [px, pz] of planterCoords) {
    const pot = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.58, 0.52, 0.58)), planterMat);
    pot.position.set(px, 0.24, pz);
    pot.castShadow = true;
    pot.receiveShadow = true;
    const bush = new THREE.Mesh(trackGeo(new THREE.DodecahedronGeometry(0.36, 1)), foliageLight);
    bush.position.set(px, 0.72, pz);
    bush.scale.set(1, 1.15, 1);
    bush.castShadow = true;
    exteriorGroundGroup.add(pot, bush);
  }

  // Distant backyard tree line on West/South perimeter so looking out windows feels natural
  const shrubSpots: [number, number, number][] = [
    [-8.2, inToM(260), 1.4],
    [-9.5, inToM(380), 1.8],
    [-8.6, inToM(690), 1.5],
    [inToM(140), inToM(820), 1.6],
    [inToM(340), inToM(860), 1.9],
    [inToM(540), inToM(830), 1.5],
  ];
  for (const [tx, tz, sc] of shrubSpots) {
    const tree = new THREE.Mesh(
      trackGeo(new THREE.ConeGeometry(0.85 * sc, 2.8 * sc, 7)),
      sc > 1.6 ? foliageDark : foliageLight,
    );
    tree.position.set(tx, 1.25 * sc - 0.16, tz);
    tree.castShadow = true;
    exteriorGroundGroup.add(tree);
  }

  scene.add(exteriorGroundGroup);

  let isArMode = false;
  let userGroundVisible = true;

  const syncExteriorVisibility = () => {
    skyGroup.visible = !isArMode;
    exteriorGroundGroup.visible = !isArMode && userGroundVisible;
  };

  return {
    setXrPassthroughMode(isAr: boolean) {
      isArMode = isAr;
      if (isAr) {
        scene.background = null;
        scene.fog = null;
        renderer.setClearAlpha(0);
        hemiLight.intensity = 1.05;
        sunLight.intensity = 1.55;
        fillLight.intensity = 0.72;
        scene.environmentIntensity = 0.85;
      } else {
        scene.background = skyFallbackBg;
        scene.fog = desktopFog;
        renderer.setClearAlpha(1);
        hemiLight.intensity = 0.78;
        sunLight.intensity = 1.85;
        fillLight.intensity = 0.56;
        scene.environmentIntensity = 0.72;
      }
      syncExteriorVisibility();
    },
    setExteriorGroundVisible(visible: boolean) {
      userGroundVisible = visible;
      syncExteriorVisibility();
    },
    dispose() {
      scene.environment = null;
      scene.background = null;
      scene.fog = null;
      envRT.dispose();
      scene.remove(lightsGroup, skyGroup, exteriorGroundGroup);
      for (const g of disposablesGeo) g.dispose();
      for (const m of disposablesMat) m.dispose();
    },
  };
}
