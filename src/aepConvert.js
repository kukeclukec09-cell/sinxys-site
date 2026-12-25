// Reads and relabels the version stamp inside After Effects files.
//
// What this does and does not do:
//  - It reads the "head" chunk of a .aep project (or a .ffx preset) and, for a
//    downgrade, rewrites the version stamp After Effects checks when opening.
//  - It does NOT rebuild the project's contents for the older version. Anything
//    newer than the target version stays in the file, and the older After
//    Effects may drop it, misread it, or refuse the file.
//  - Newer targets are never relabelled: After Effects already opens older
//    files, and stamping an old file as newer would make it be read with the
//    wrong rules.
//
// Layout facts come from the open-source py_aep / aep_parser projects (AEP) and
// the FFX Compatibility Tool research notes (FFX). The offsets were checked
// against files written by py_aep.

export const AE_VERSIONS = [
  { major: 15, name: 'CC 2018' },
  { major: 16, name: 'CC 2019' },
  { major: 17, name: '2020' },
  { major: 18, name: '2021' },
  { major: 22, name: '2022' },
  { major: 23, name: '2023' },
  { major: 24, name: '2024' },
  { major: 25, name: '2025' },
  { major: 26, name: '2026' },
];

// (file format version, minor) After Effects stamps for each release.
const AEP_FORMAT = {
  15: [92, 14],
  16: [93, 5],
  17: [93, 22],
  18: [93, 29],
  22: [93, 43],
  23: [94, 9],
  24: [95, 6],
  25: [96, 9],
  26: [97, 2],
};

export const HEADER_READ_BYTES = 65536;

export function versionName(major) {
  const found = AE_VERSIONS.find((version) => version.major === major);
  return found ? `After Effects ${found.name}` : `After Effects ${major}.x`;
}

function tag(bytes, offset) {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

// Finds the top-level "head" chunk. Returns its data offset or -1.
function findHead(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  for (let guard = 0; guard < 64 && offset + 8 <= bytes.length; guard += 1) {
    const id = tag(bytes, offset);
    const size = view.getUint32(offset + 4);
    if (id === 'head') return offset + 8;
    offset += 8 + size + (size & 1);
  }
  return -1;
}

// bytes: the first HEADER_READ_BYTES (or fewer) bytes of the file.
export function readHeader(bytes) {
  if (!bytes || bytes.length < 32) return { kind: null, reason: 'too_small' };
  if (tag(bytes, 0) !== 'RIFX') return { kind: null, reason: 'not_ae' };
  const form = tag(bytes, 8);
  if (form !== 'Egg!' && form !== 'FaFX') return { kind: null, reason: 'not_ae' };

  const dataOffset = findHead(bytes);
  if (dataOffset < 0) return { kind: null, reason: 'no_head' };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = view.getUint32(dataOffset - 4);

  if (form === 'Egg!') {
    if (size < 8 || dataOffset + 8 > bytes.length) return { kind: null, reason: 'no_head' };
    const word = view.getUint32(dataOffset + 4);
    return {
      kind: 'aep',
      dataOffset,
      formatVersion: bytes[dataOffset + 1],
      formatMinor: bytes[dataOffset + 3],
      word,
      major: ((word >>> 26) & 0x1f) * 8 + ((word >>> 19) & 0x07),
      minor: (word >>> 15) & 0x0f,
      build: word & 0xff,
    };
  }

  if (size < 8 || dataOffset + 8 > bytes.length) return { kind: null, reason: 'no_head' };
  return { kind: 'ffx', dataOffset, formatVersion: view.getUint32(dataOffset + 4) };
}

export function describeHeader(header) {
  if (header.kind === 'aep') {
    return `${versionName(header.major)} (${header.major}.${header.minor}x${header.build}, format ${header.formatVersion}.${header.formatMinor})`;
  }
  if (header.kind === 'ffx') {
    const matches = AE_VERSIONS.filter((version) => AEP_FORMAT[version.major][0] === header.formatVersion);
    const range = matches.length
      ? matches.length === 1
        ? matches[0].name
        : `${matches[0].name}–${matches[matches.length - 1].name}`
      : null;
    return range ? `Preset format ${header.formatVersion} (After Effects ${range})` : `Preset format ${header.formatVersion}`;
  }
  return 'Unknown';
}

function mustRead(header, label) {
  return header.kind === label;
}

// Decides what to do for a target version. Never touches any bytes.
export function planConversion(header, targetMajor) {
  const target = AE_VERSIONS.find((version) => version.major === targetMajor);
  if (!target || !header || !header.kind) {
    return { action: 'blocked', title: 'Pick a file and a version', text: '', warnings: [] };
  }
  const targetName = `After Effects ${target.name}`;

  if (mustRead(header, 'aep')) {
    const source = header.major;
    if (source === targetMajor) {
      return { action: 'none', title: 'Already that version', text: `This project was saved in ${versionName(source)}. Nothing to change.`, warnings: [] };
    }
    if (source < targetMajor) {
      return {
        action: 'none',
        title: 'No conversion needed',
        text: `${targetName} opens projects from ${versionName(source)} directly and upgrades them the first time you save. Stamping an old file as newer would make After Effects read it with the wrong rules, so this tool leaves it alone.`,
        warnings: [],
      };
    }
    if (source >= 23 && targetMajor <= 22) {
      return {
        action: 'blocked',
        title: 'Can’t relabel across After Effects 2023',
        text: 'After Effects 2023 changed how layers are stored. An older After Effects cannot read a relabelled file, so a stamp change would just give you a broken project. Open it in After Effects and use File → Save a Copy As, or pick 2023 or newer.',
        warnings: [],
      };
    }
    if (source >= 17 && targetMajor <= 16) {
      return {
        action: 'blocked',
        title: 'Can’t relabel across After Effects 2020',
        text: 'After Effects 2020 changed how the Media Replacement folder is stored. An older After Effects cannot read a relabelled file. Open it in After Effects and use File → Save a Copy As, or pick 2020 or newer.',
        warnings: [],
      };
    }
    const warnings = [
      'Only the version label changes. The project’s contents are not rebuilt for the older version.',
      'Features added after your target version may be dropped, shown wrong, or stop the project opening.',
    ];
    const jump = AE_VERSIONS.findIndex((v) => v.major === source) - AE_VERSIONS.findIndex((v) => v.major === targetMajor);
    if (jump >= 3) warnings.push('This is a big jump back, so the chance of problems is higher. Keep your original file.');
    return { action: 'patch', title: `Relabel for ${targetName}`, text: `From ${versionName(source)} to ${targetName}.`, warnings };
  }

  // Presets (.ffx)
  const targetFormat = AEP_FORMAT[targetMajor][0];
  if (header.formatVersion <= targetFormat) {
    return {
      action: 'none',
      title: header.formatVersion === targetFormat ? 'Already compatible' : 'No conversion needed',
      text:
        header.formatVersion === targetFormat
          ? `This preset already uses the format ${targetName} expects.`
          : `${targetName} opens presets saved by older versions directly, so this one needs no change.`,
      warnings: [],
    };
  }
  return {
    action: 'patch',
    title: `Relabel for ${targetName}`,
    text: `Preset format ${header.formatVersion} → ${targetFormat}.`,
    warnings: [
      'Preset conversion is experimental and unverified on real After Effects installs. Test it on a copy.',
      'Only the version label changes. Effects or settings added after your target version may be ignored or fail to apply.',
    ],
  };
}

// head: a copy of the first bytes of the file. Returns the patched copy.
export function applyPatch(head, header, targetMajor) {
  const out = new Uint8Array(head);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const base = header.dataOffset;

  if (header.kind === 'aep') {
    const [format, minor] = AEP_FORMAT[targetMajor];
    out[base + 1] = format;
    out[base + 3] = minor;
    let word = view.getUint32(base + 4);
    const keep = ~((0x1f << 26) | (0x07 << 19) | (0x0f << 15) | 0xff) >>> 0;
    word = ((word & keep) | (Math.floor(targetMajor / 8) << 26) | ((targetMajor % 8) << 19) | (0 << 15) | 1) >>> 0;
    view.setUint32(base + 4, word);
  } else if (header.kind === 'ffx') {
    view.setUint32(base + 4, AEP_FORMAT[targetMajor][0]);
  } else {
    throw new Error('Unsupported file.');
  }
  return out;
}

export function outputName(originalName, targetMajor, overwrite) {
  if (overwrite) return originalName;
  const target = AE_VERSIONS.find((version) => version.major === targetMajor);
  const tag = target ? target.name.replace(/^CC\s+/, '') : String(targetMajor);
  const dot = originalName.lastIndexOf('.');
  const stem = dot > 0 ? originalName.slice(0, dot) : originalName;
  const ext = dot > 0 ? originalName.slice(dot) : '';
  return `${stem}_AE${tag}${ext}`;
}
