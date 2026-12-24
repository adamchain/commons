/** Draw the Instagram Story card. The export is only this card, never the share sheet. */

export type StoryCardInput = {
  backdrop: "cream" | "cover";
  coverSrc: string | null;
  kicker: string;
  title: string;
  when: string;
  place: string;
  logoSrc: string;
  linkLabel: string;
};

const W = 1080;
const H = 1920;
const CREAM = "#f4efe6";
const INK = "#1c1915";
const MUTED = "#8a8178";
const RED = "#c13b3b";

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => {
      void fetch(src)
        .then((res) => (res.ok ? res.blob() : Promise.reject()))
        .then((blob) => {
          const url = URL.createObjectURL(blob);
          const retry = new Image();
          retry.onload = () => {
            URL.revokeObjectURL(url);
            resolve(retry);
          };
          retry.onerror = () => {
            URL.revokeObjectURL(url);
            resolve(null);
          };
          retry.src = url;
        })
        .catch(() => resolve(null));
    };
    img.src = src;
  });
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/** Fit the whole image inside the box. Nothing is cropped. */
function drawContained(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const scale = Math.min(w / img.width, h / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

function wrapLink(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (ctx.measureText(text).width <= maxWidth) return [text];
  const slash = text.indexOf("/");
  if (slash > 0 && slash < text.length - 1) {
    const head = text.slice(0, slash);
    const tail = text.slice(slash);
    if (ctx.measureText(head).width <= maxWidth && ctx.measureText(tail).width <= maxWidth) {
      return [head, tail];
    }
  }
  return [fitLine(ctx, text, maxWidth)];
}

function fitLine(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return `${cut}…`;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) {
      current = next;
      continue;
    }
    if (current) lines.push(current);
    current = word;
    if (lines.length === maxLines - 1) break;
  }
  if (current && lines.length < maxLines) lines.push(current);
  if (lines.length === maxLines && words.join(" ") !== lines.join(" ")) {
    let last = lines[maxLines - 1];
    while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last}…`;
  }
  return lines;
}

export async function renderStoryCardPng(input: StoryCardInput): Promise<string> {
  await document.fonts?.ready;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Couldn't draw the story card.");

  const cover = input.coverSrc ? await loadImage(input.coverSrc) : null;
  const logo = await loadImage(input.logoSrc);

  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, W, H);
  if (input.backdrop === "cover" && cover) {
    ctx.save();
    ctx.filter = "blur(36px)";
    const scale = Math.max(W / cover.width, H / cover.height) * 1.12;
    const dw = cover.width * scale;
    const dh = cover.height * scale;
    ctx.drawImage(cover, (W - dw) / 2, (H - dh) / 2, dw, dh);
    ctx.restore();
    ctx.fillStyle = "rgba(40, 32, 28, 0.28)";
    ctx.fillRect(0, 0, W, H);
  }

  const cardW = 820;
  const cardX = (W - cardW) / 2;
  const bodyTopPad = 48;
  const titleLines = (() => {
    ctx.font = "750 52px Inter, system-ui, sans-serif";
    return wrapText(ctx, input.title, cardW - 80, 3);
  })();
  // Baselines below match the draws under the cover. The footer sits inside
  // the card, with room under the logo and "Come with me".
  const textH =
    bodyTopPad +
    56 +
    titleLines.length * 60 +
    (input.when ? 48 : 0) +
    (input.place ? 44 : 0);
  const footerH = 8 + 48 + 40;
  const bodyH = textH + footerH;
  // Instagram covers the top and bottom of a Story. Keep the whole card,
  // including the logo and the link, inside that clear area.
  const safeTop = 220;
  const safeBottom = 350;
  const pillGap = 28;
  const pillH = 88;
  const maxCardH = H - safeTop - safeBottom - pillGap - pillH;
  let coverH = cover ? 560 : 0;
  if (coverH + bodyH > maxCardH) coverH = Math.max(240, maxCardH - bodyH);
  const cardH = coverH + bodyH;
  const stackH = cardH + pillGap + pillH;
  const cardY = Math.round(safeTop + Math.max(0, (H - safeTop - safeBottom - stackH) / 2));

  ctx.save();
  ctx.shadowColor = "rgba(28, 20, 16, 0.18)";
  ctx.shadowBlur = 36;
  ctx.shadowOffsetY = 16;
  roundRect(ctx, cardX, cardY, cardW, cardH, 48);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRect(ctx, cardX, cardY, cardW, cardH, 48);
  ctx.clip();
  if (cover) {
    ctx.fillStyle = CREAM;
    ctx.fillRect(cardX, cardY, cardW, coverH);
    drawContained(ctx, cover, cardX, cardY, cardW, coverH);
  }
  ctx.restore();

  let y = cardY + coverH + bodyTopPad;
  ctx.fillStyle = RED;
  ctx.font = "750 28px Inter, system-ui, sans-serif";
  ctx.fillText(input.kicker.toUpperCase(), cardX + 40, y);
  y += 56;
  ctx.fillStyle = INK;
  ctx.font = "750 52px Inter, system-ui, sans-serif";
  for (const line of titleLines) {
    ctx.fillText(line, cardX + 40, y);
    y += 60;
  }
  if (input.when) {
    ctx.font = "600 34px Inter, system-ui, sans-serif";
    ctx.fillText(fitLine(ctx, input.when, cardW - 80), cardX + 40, y);
    y += 48;
  }
  if (input.place) {
    ctx.fillStyle = MUTED;
    ctx.font = "500 32px Inter, system-ui, sans-serif";
    ctx.fillText(fitLine(ctx, input.place, cardW - 80), cardX + 40, y);
    y += 44;
  }
  y += 8;
  ctx.strokeStyle = "#efe6dc";
  ctx.beginPath();
  ctx.moveTo(cardX + 40, y);
  ctx.lineTo(cardX + cardW - 40, y);
  ctx.stroke();
  y += 48;
  if (logo) {
    const logoH = 36;
    const logoW = (logo.width / logo.height) * logoH;
    ctx.drawImage(logo, cardX + 40, y - 28, logoW, logoH);
  }
  ctx.fillStyle = INK;
  ctx.font = "600 30px Inter, system-ui, sans-serif";
  const come = "Come with me";
  ctx.fillText(come, cardX + cardW - 40 - ctx.measureText(come).width, y);

  const pill = input.linkLabel;
  const pillSize = 28;
  ctx.font = `700 ${pillSize}px Inter, system-ui, sans-serif`;
  const pillLines = wrapLink(ctx, pill, 820);
  const pillW = Math.min(
    960,
    Math.max(320, ...pillLines.map((line) => ctx.measureText(line).width + 64)),
  );
  const pillX = (W - pillW) / 2;
  const pillY = cardY + cardH + pillGap;
  roundRect(ctx, pillX, pillY, pillW, pillH, 36);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.fillStyle = INK;
  const lineStart = pillLines.length === 1 ? pillY + 54 : pillY + 36;
  pillLines.forEach((line, index) => {
    ctx.fillText(line, pillX + (pillW - ctx.measureText(line).width) / 2, lineStart + index * 32);
  });

  return canvas.toDataURL("image/png");
}
