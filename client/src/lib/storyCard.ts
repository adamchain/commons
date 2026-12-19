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
  const coverH = cover ? 620 : 0;
  const bodyTopPad = 36;
  const titleLines = (() => {
    ctx.font = "750 52px Inter, system-ui, sans-serif";
    return wrapText(ctx, input.title, cardW - 80, 3);
  })();
  const bodyH = bodyTopPad + 36 + titleLines.length * 60 + (input.when ? 48 : 0) + (input.place ? 44 : 0) + 88;
  const cardH = coverH + bodyH;
  const cardY = Math.round((H - cardH - 120) / 2);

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
    ctx.fillText(input.when, cardX + 40, y);
    y += 48;
  }
  if (input.place) {
    ctx.fillStyle = MUTED;
    ctx.font = "500 32px Inter, system-ui, sans-serif";
    ctx.fillText(input.place, cardX + 40, y);
    y += 44;
  }
  y += 18;
  ctx.strokeStyle = "#efe6dc";
  ctx.beginPath();
  ctx.moveTo(cardX + 40, y);
  ctx.lineTo(cardX + cardW - 40, y);
  ctx.stroke();
  y += 52;
  if (logo) {
    const logoH = 36;
    const logoW = (logo.width / logo.height) * logoH;
    ctx.drawImage(logo, cardX + 40, y - 28, logoW, logoH);
  }
  ctx.fillStyle = INK;
  ctx.font = "600 30px Inter, system-ui, sans-serif";
  const come = "Come with me";
  ctx.fillText(come, cardX + cardW - 40 - ctx.measureText(come).width, y);

  const pill = input.linkLabel.toUpperCase();
  ctx.font = "700 28px Inter, system-ui, sans-serif";
  const pillW = Math.max(280, ctx.measureText(pill).width + 72);
  const pillH = 72;
  const pillX = (W - pillW) / 2;
  const pillY = cardY + cardH + 36;
  roundRect(ctx, pillX, pillY, pillW, pillH, 36);
  ctx.fillStyle = "#fff";
  ctx.fill();
  ctx.fillStyle = INK;
  ctx.fillText(pill, pillX + (pillW - ctx.measureText(pill).width) / 2, pillY + 46);

  return canvas.toDataURL("image/png");
}
