import { createCanvas, GlobalFonts, loadImage, type Canvas, type SKRSContext2D } from '@napi-rs/canvas';
import path from 'path';
import fs from 'fs';
import {
  ASSETS_DIR,
  CARD_WIDTH,
  CARD_HEIGHT,
  CARD_CORNER_RADIUS,
  GROUPS,
  MEMBER_SIGNS,
  SEASON_OUTLINE_STARTS,
  UNIT_LAYOUT,
  STANDARD_LAYOUT,
  resolveCollab,
  parseUnitMembers,
  formatUnitName,
} from './constants';
import { resolveColors, detectGroup } from './theme';

let fontsLoaded = false;

export function ensureFontsLoaded(customAssetsDir?: string) {
  if (fontsLoaded) return;
  const baseDir = customAssetsDir || ASSETS_DIR;
  const fontsPath = path.join(baseDir, 'fonts');

  const fontFiles = [
    { file: 'CardMedium.otf', family: 'CardMedium' },
    { file: 'CardBold.otf', family: 'CardBold' },
    { file: 'CardOutline.otf', family: 'CardOutline' },
    { file: 'CardSerial.ttf', family: 'CardSerial' },
    { file: 'CardNumber.ttf', family: 'CardNumber' },
  ];

  for (const { file, family } of fontFiles) {
    const fullPath = path.join(fontsPath, file);
    if (fs.existsSync(fullPath)) {
      GlobalFonts.registerFromPath(fullPath, family);
    }
  }
  fontsLoaded = true;
}

export interface RenderCardOptions {
  member: string;
  season?: string;
  className?: string;
  collectionNo?: string;
  group?: string; // 'tripleS' | 'ARTMS' | 'idntt'
  backgroundColor?: string;
  textColor?: string;
  showSignature?: boolean;
  showTopLogo?: boolean;
  showRibbon?: boolean;
  /** Collab brand, e.g. 'everline' -> top shows "tripleS × EVERLINE" and the bottom uses the collab layout */
  collab?: string;
  assetsDir?: string;
}

function round(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function tint(image: any, color: string): Canvas {
  const c = createCanvas(image.width, image.height);
  const x = c.getContext('2d');
  x.drawImage(image, 0, 0);
  x.globalCompositeOperation = 'source-in';
  x.fillStyle = color;
  x.fillRect(0, 0, c.width, c.height);
  return c;
}

function imageFit(ctx: SKRSContext2D, image: any, x: number, y: number, w: number, h: number) {
  const iw = image.width || w;
  const ih = image.height || h;
  const s = Math.min(w / iw, h / ih);
  ctx.drawImage(image, x, y + (h - ih * s) / 2, iw * s, ih * s);
}

function text(
  ctx: SKRSContext2D,
  value: string | number | null | undefined,
  x: number,
  y: number,
  size: number,
  max: number,
  font = 'CardMedium',
  align: 'left' | 'right' | 'center' = 'left'
) {
  const v = value == null ? '' : String(value);
  if (!v) return;
  ctx.save();
  ctx.textAlign = align;
  ctx.textBaseline = 'top';
  const weight = font === 'CardBold' ? 700 : 500;
  ctx.font = `${weight} ${size}px ${font}, sans-serif`;
  const measured = ctx.measureText(v).width;
  if (measured > max) {
    ctx.font = `${weight} ${Math.max(12, (size * max) / measured)}px ${font}, sans-serif`;
  }
  ctx.fillText(v, x, y, max);
  ctx.restore();
}

/**
 * Regular-weight look: the card font only ships in Medium, so draw it on a
 * separate layer and shave a little off every edge. width = target text width.
 */
function thinText(
  ctx: SKRSContext2D,
  value: string,
  x: number,
  y: number,
  size: number,
  width: number,
  color: string,
  shave = 1.3
) {
  const layer = createCanvas(Math.ceil(width) + 20, Math.ceil(size * 1.6));
  const l = layer.getContext('2d');
  l.font = `500 ${size}px CardMedium, sans-serif`;
  l.textBaseline = 'top';
  // Too wide at this size -> shrink the font instead of squeezing the letters
  const natural = l.measureText(value).width;
  if (natural > width) l.font = `500 ${(size * width) / natural}px CardMedium, sans-serif`;
  const spacing = (width - l.measureText(value).width) / Math.max(1, value.length - 1);
  l.letterSpacing = `${spacing}px`;
  l.fillStyle = color;
  l.fillText(value, 4, 4);
  l.globalCompositeOperation = 'destination-out';
  l.lineWidth = shave;
  l.lineJoin = 'round';
  l.strokeStyle = '#000000';
  l.strokeText(value, 4, 4);
  ctx.drawImage(layer, x - 4, y - 4);
}

function drawSeason(
  ctx: SKRSContext2D,
  value: string | number | null | undefined,
  outlineStart: number | null | undefined,
  x: number,
  y: number,
  max = 782
) {
  ctx.save();
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  const str = value == null ? '' : String(value);
  const splitIdx = outlineStart == null || outlineStart < 0 ? 5 : outlineStart;
  const solidText = str.slice(0, splitIdx);
  const outlineText = str.slice(splitIdx);

  const runs = [
    { text: solidText, font: 'CardMedium', width: 0 },
    { text: outlineText, font: 'CardOutline', width: 0 },
  ].filter((r) => r.text);

  for (const r of runs) {
    ctx.font = `500 126px ${r.font}, sans-serif`;
    r.width = ctx.measureText(r.text).width;
  }
  const total = runs.reduce((s, r) => s + r.width, 0);
  const scale = total > 0 ? Math.min(1, max / total) : 1;
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  let dx = 0;
  for (const r of runs) {
    ctx.font = `500 126px ${r.font}, sans-serif`;
    ctx.fillText(r.text, dx, 0);
    dx += r.width;
  }
  ctx.restore();
}

function drawNumbering(
  ctx: SKRSContext2D,
  number: string | null | undefined,
  serial?: string | number | null
) {
  const numStr = number == null ? '' : String(number).trim();
  const serStr =
    serial == null || String(serial).trim() === ''
      ? ''
      : '#' + String(serial).replace(/^#/, '').padStart(6, '0');
  if (!numStr && !serStr) return;

  ctx.save();
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const runs = [
    { text: numStr, font: `700 ${serStr ? 54 : 56}px CardNumber, sans-serif`, width: 0 },
    { text: serStr, font: `400 60px CardSerial, sans-serif`, width: 0 },
  ].filter((r) => r.text);

  for (const r of runs) {
    ctx.font = r.font;
    r.width = ctx.measureText(r.text).width;
  }
  const gap = runs.length === 2 ? (1479 / 2) * 0.025 : 0;
  const total = runs.reduce((s, r) => s + r.width, 0) + gap;
  const scale = Math.min(1, 440 / total);

  ctx.translate(739.5, 59);
  ctx.scale(scale, scale);
  let x = -total / 2;
  for (const r of runs) {
    ctx.font = r.font;
    const m = ctx.measureText(r.text);
    const ascent = m.actualBoundingBoxAscent ?? 22;
    const descent = m.actualBoundingBoxDescent ?? 0;
    const yOffset = (ascent - descent) / 2;
    ctx.fillText(r.text, x, yOffset);
    x += r.width + gap;
  }
  ctx.restore();
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Bounding box of the visible (non-transparent) pixels of an image. */
function contentBounds(image: any, alphaMin = 40): Rect {
  const c = createCanvas(image.width, image.height);
  const x = c.getContext('2d');
  x.drawImage(image, 0, 0);
  const { data, width, height } = x.getImageData(0, 0, image.width, image.height);

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      if (data[(py * width + px) * 4 + 3] > alphaMin) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, w: width, h: height };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function resolveSignPath(assets: string, info?: { sign?: string | null }): string | null {
  if (!info?.sign) return null;
  const full = path.join(assets, info.sign);
  if (fs.existsSync(full)) return full;
  // Check flat signs folder fallback
  return path.join(assets, 'signs', path.basename(info.sign));
}

/**
 * Unit class: draws two signatures. images[0] = smaller S number (left, higher),
 * images[1] = larger S number (right, lower). Layout numbers live in UNIT_LAYOUT.
 */
function drawUnitSigns(ctx: SKRSContext2D, images: any[], color: string) {
  const L = UNIT_LAYOUT;
  const items = images.map((image) => ({ tinted: tint(image, color), box: contentBounds(image) }));

  const layout = (scale: number): Rect[] => {
    const a = { w: items[0].box.w * scale, h: items[0].box.h * scale };
    const b = { w: items[1].box.w * scale, h: items[1].box.h * scale };
    return [
      { x: L.signLeft.x, y: L.signLeft.y, ...a },
      { x: L.signRight.x - b.w, y: L.signRight.y - b.h, ...b },
    ];
  };

  const overlapRatio = (r: Rect[]) => {
    const ox = Math.min(r[0].x + r[0].w, r[1].x + r[1].w) - Math.max(r[0].x, r[1].x);
    const oy = Math.min(r[0].y + r[0].h, r[1].y + r[1].h) - Math.max(r[0].y, r[1].y);
    if (ox <= 0 || oy <= 0) return 0;
    return (ox * oy) / Math.min(r[0].w * r[0].h, r[1].w * r[1].h);
  };

  // Shrink both signatures a little when two big ones would collide
  let scale = L.signScale;
  let rects = layout(scale);
  while (overlapRatio(rects) > L.signMaxOverlap && scale > L.signMinScale) {
    scale = Math.max(L.signMinScale, scale * 0.97);
    rects = layout(scale);
  }

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  items.forEach((it, i) => {
    const r = rects[i];
    ctx.drawImage(it.tinted, it.box.x, it.box.y, it.box.w, it.box.h, r.x, r.y, r.w, r.h);
  });
  ctx.restore();
}

/** Unit class: vertical divider + white box to the right of the sign area. */
function drawUnitBox(ctx: SKRSContext2D, color: string) {
  const { divider, whiteBox } = UNIT_LAYOUT;
  ctx.fillStyle = color;
  ctx.fillRect(divider.x, whiteBox.y, divider.width, whiteBox.height);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(whiteBox.x, whiteBox.y, whiteBox.width, whiteBox.height);
}

/** Collab class: vertical white box on the right side of the sign area. */
function drawCollabBox(ctx: SKRSContext2D, box: { x: number; y: number; width: number; height: number }) {
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(box.x, box.y, box.width, box.height);
}

/** Collab class: footer line (copyright) in CardMedium, fitted to the configured width. */
function drawCollabFooter(
  ctx: SKRSContext2D,
  footer: { text: string; x: number; y: number; width: number; size: number },
  color: string
) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = `500 ${footer.size}px CardMedium, sans-serif`;
  const measured = ctx.measureText(footer.text).width;
  if (measured > 0) {
    ctx.font = `500 ${(footer.size * footer.width) / measured}px CardMedium, sans-serif`;
  }
  ctx.fillText(footer.text, footer.x, footer.y);
  ctx.restore();
}

function sidebar(
  ctx: SKRSContext2D,
  card: { member: string; group: string; collectionNo?: string; fg: string; sideLogo?: any }
) {
  ctx.save();
  ctx.translate(983, 97);
  ctx.rotate(Math.PI / 2);

  ctx.fillStyle = card.fg;
  const cardNumText = card.collectionNo || '';
  const hasNumbering = !!cardNumText;

  // 1. Member name: local (52, 33)
  text(ctx, card.member, 52, 33, 56, hasNumbering ? 430 : 650, 'CardBold');

  // 2. Center Numbering
  if (hasNumbering) {
    drawNumbering(ctx, cardNumText, null);
  }

  // 3. Group Wordmark (sideLogo or text fallback)
  if (card.sideLogo) {
    const s = Math.min(1, 290 / card.sideLogo.width, 60 / card.sideLogo.height);
    const sw = card.sideLogo.width * s;
    const sh = card.sideLogo.height * s;
    const t = tint(card.sideLogo, card.fg);
    ctx.drawImage(t, 1427 - sw, (118 - sh) / 2, sw, sh);
  } else {
    text(ctx, card.group, 1427, 33, 56, hasNumbering ? 410 : 650, 'CardBold', 'right');
  }

  ctx.restore();
}

/**
 * Renders an authentic Modhaus Objekt back photocard onto a native Skia Canvas.
 * Supports tripleS, ARTMS, and idntt.
 */
export async function renderCardToCanvas(options: RenderCardOptions): Promise<Canvas> {
  const assets = options.assetsDir || ASSETS_DIR;
  ensureFontsLoaded(assets);

  const group = detectGroup(options.member, options.group);
  const groupConfig = GROUPS[group] || GROUPS.tripleS;

  const season = options.season || groupConfig.defaultSeason;
  const className = options.className || groupConfig.defaultClass;
  const normalizedClass = className.toLowerCase();

  // Unit class: member like 'S5 × S22' -> two signatures
  const unit = normalizedClass === 'unit' ? parseUnitMembers(options.member) : null;
  const displayMember = unit ? formatUnitName(unit) : options.member;

  // Collab mode (e.g. tripleS × EVERLINE)
  const collab = resolveCollab(options.collab);

  // Default tripleS layout (white box + footer). Collab has its own config.
  const standard =
    group === 'tripleS' && !collab && normalizedClass !== 'special' && normalizedClass !== 'premier'
      ? STANDARD_LAYOUT
      : null;
  const lineHeight = standard?.lineHeight ?? 3;

  const colors = await resolveColors({
    group,
    season,
    member: options.member,
    className,
    collectionNo: options.collectionNo,
    backgroundColor: options.backgroundColor,
    textColor: options.textColor,
  });

  // 1. Resolve Logos
  const topLogoPath = path.join(assets, groupConfig.topLogo);
  const sideLogoPath = groupConfig.sideLogo ? path.join(assets, groupConfig.sideLogo) : null;

  // 2. Resolve Signature
  const signInfo = MEMBER_SIGNS[options.member];
  const signPath = resolveSignPath(assets, signInfo);
  const unitSignPaths = unit ? unit.map((u) => resolveSignPath(assets, MEMBER_SIGNS[u.name])) : [];

  // 3. Resolve Texture (Special, Premier, Unit)
  let texturePath: string | null = null;
  if (normalizedClass === 'special') {
    texturePath = path.join(assets, 'textures', groupConfig.id, 'special/back.png');
    if (!fs.existsSync(texturePath)) texturePath = path.join(assets, 'textures/special-back.png');
  } else if (normalizedClass === 'premier') {
    texturePath = path.join(assets, 'textures', groupConfig.id, 'premier/back.png');
    if (!fs.existsSync(texturePath)) texturePath = path.join(assets, 'textures/premier-back.png');
  } else if (normalizedClass === 'unit') {
    texturePath = path.join(assets, 'textures', groupConfig.id, 'unit/back.png');
  }

  const collabCrossPath = collab ? path.join(assets, collab.cross.file) : null;
  const collabWordmarkPath = collab ? path.join(assets, collab.wordmark.file) : null;

  const [topLogo, sideLogo, signature, backTexture, unitSigns, collabCross, collabWordmark] = await Promise.all([
    fs.existsSync(topLogoPath) && options.showTopLogo !== false ? loadImage(topLogoPath).catch(() => null) : null,
    sideLogoPath && fs.existsSync(sideLogoPath) ? loadImage(sideLogoPath).catch(() => null) : null,
    signPath && fs.existsSync(signPath) && options.showSignature !== false ? loadImage(signPath).catch(() => null) : null,
    texturePath && fs.existsSync(texturePath) ? loadImage(texturePath).catch(() => null) : null,
    Promise.all(
      unitSignPaths.map((p) =>
        p && fs.existsSync(p) && options.showSignature !== false ? loadImage(p).catch(() => null) : null
      )
    ),
    collabCrossPath && fs.existsSync(collabCrossPath) ? loadImage(collabCrossPath).catch(() => null) : null,
    collabWordmarkPath && fs.existsSync(collabWordmarkPath) ? loadImage(collabWordmarkPath).catch(() => null) : null,
  ]);

  const canvas = createCanvas(CARD_WIDTH, CARD_HEIGHT);
  const ctx = canvas.getContext('2d');

  // 1. Outer White base
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  // 2. Clipped Colored inner card
  ctx.save();
  round(ctx, -48, 97, 1034, 1479, 48);
  ctx.clip();
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 97, 986, 1479);
  if (backTexture) {
    ctx.drawImage(backTexture, 0, 0, CARD_WIDTH, CARD_HEIGHT);
  }
  ctx.restore();

  // 3. Top Logo
  ctx.fillStyle = colors.textColor;
  if (topLogo) {
    const t = tint(topLogo, colors.textColor);
    const bounds = groupConfig.topLogoBounds;
    if (bounds) {
      const targetH = bounds.height;
      const targetW = bounds.width || (topLogo.width * (targetH / topLogo.height));
      const off = collab?.groupLogoOffset || { dx: 0, dy: 0 };
      ctx.drawImage(t, bounds.x + off.dx, bounds.y + off.dy, targetW, targetH);
    } else {
      const s = Math.min(1, 550 / topLogo.width, 140 / topLogo.height);
      imageFit(ctx, t, 57, 151, Math.min(550, topLogo.width) * s, Math.min(140, topLogo.height) * s);
    }
  } else {
    text(ctx, groupConfig.name, 57, 178, 64, 720, 'CardBold');
  }

  // 3b. Collab: "×" and brand wordmark next to the group logo
  if (collab && options.showTopLogo !== false) {
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    if (collabCross) {
      const c = collab.cross;
      ctx.drawImage(tint(collabCross, colors.textColor), c.x, c.y, c.width, c.height);
    }
    if (collabWordmark) {
      const w = collab.wordmark;
      ctx.drawImage(tint(collabWordmark, colors.textColor), w.x, w.y, w.width, w.height);
    } else {
      // Fallback when the wordmark file is missing
      ctx.fillStyle = colors.textColor;
      text(ctx, collab.name, collab.wordmark.x, collab.wordmark.y - 4, 40, collab.wordmark.width, 'CardBold');
    }
    ctx.restore();
  }

  // 4. Rows (NAME, CLASS, SEASON)
  const rows = [
    ['NAME', displayMember, 357],
    ['CLASS', className, 579],
    ['SEASON', season, 799],
  ];

  const digitIndex = season.search(/\d/);
  const outlineStart = SEASON_OUTLINE_STARTS[season.toLowerCase()] ?? (digitIndex !== -1 ? digitIndex : 5);

  for (const [label, val, y] of rows) {
    ctx.fillStyle = colors.textColor;
    ctx.fillRect(57, y as number, 771, lineHeight);
    if (standard) {
      const width = standard.labelWidths[label as 'NAME' | 'CLASS' | 'SEASON'];
      thinText(ctx, label as string, 57, (y as number) + 16, 40, width, colors.textColor);
    } else {
      text(ctx, label, 57, (y as number) + 16, 40, 700, 'CardBold');
    }
    const offsets = (collab || standard)?.rowValueOffsets;
    const off = offsets?.[String(label).toLowerCase() as 'name' | 'class' | 'season'] || { dx: 0, dy: 0 };
    if (label === 'SEASON') {
      drawSeason(ctx, val, outlineStart, 50 + off.dx, (y as number) + 79 + off.dy, 782);
    } else {
      text(ctx, val, 50 + off.dx, (y as number) + 79 + off.dy, 126, 782);
    }
  }

  // Horizontal separators
  ctx.fillStyle = colors.textColor;
  ctx.fillRect(57, 1018, 771, lineHeight);
  ctx.fillRect(57, 1331, 771, lineHeight);

  // Unit class: divider + white box on the right side of the sign area
  if (unit && UNIT_LAYOUT.whiteBox.enabled) {
    drawUnitBox(ctx, colors.textColor);
  }

  // Collab: white box on the right side of the sign area + footer line
  if (collab && !unit) {
    if (collab.whiteBox.enabled) drawCollabBox(ctx, collab.whiteBox);
    if (collab.footer) drawCollabFooter(ctx, collab.footer, colors.textColor);
  }

  // Default tripleS: white box (unit class already has its own) + footer line
  if (standard) {
    if (!unit && standard.whiteBox.enabled) drawCollabBox(ctx, standard.whiteBox);
    const { footer } = standard;
    thinText(ctx, footer.text, footer.x, footer.y, footer.size, footer.width, colors.textColor, 0.8);
  }

  // 5. Signature
  if (unit) {
    if (unitSigns.length === 2 && unitSigns.every(Boolean)) {
      drawUnitSigns(ctx, unitSigns, colors.textColor);
    }
  } else if (signature && signInfo) {
    const t = tint(signature, colors.textColor);
    ctx.drawImage(t, signInfo.position[0], signInfo.position[1], signature.width, signature.height);
  }

  // 6. Right Vertical Ribbon
  if (options.showRibbon !== false) {
    sidebar(ctx, {
      member: displayMember,
      group: groupConfig.name,
      collectionNo: options.collectionNo,
      fg: colors.textColor,
      sideLogo,
    });
  }

  // 7. Subtle Border Rim
  ctx.save();
  round(ctx, 1.5, 1.5, CARD_WIDTH - 3, CARD_HEIGHT - 3, CARD_CORNER_RADIUS);
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.08)';
  ctx.stroke();
  ctx.restore();

  return canvas;
}
