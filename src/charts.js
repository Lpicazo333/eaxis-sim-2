/**
 * Lightweight live strip chart using HTML5 Canvas for zero-dependency reliability.
 */

export class TelemetryChart {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.maxPoints = 240;
    this.series = [];
  }

  push(sample) {
    this.series.push(sample);
    if (this.series.length > this.maxPoints) {
      this.series.shift();
    }
    this.draw();
  }

  clear() {
    this.series = [];
    this.draw();
  }

  draw() {
    const c = this.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = c.clientWidth || 500;
    const h = c.clientHeight || 160;
    if (c.width !== w * dpr || c.height !== h * dpr) {
      c.width = w * dpr;
      c.height = h * dpr;
    }

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#0f172a";
    ctx.fillRect(0, 0, w, h);

    // Subtle grid lines
    ctx.strokeStyle = "#1e293b";
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = (h / 4) * i;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    if (this.series.length < 2) {
      ctx.fillStyle = "#64748b";
      ctx.font = "12px system-ui, sans-serif";
      ctx.fillText("Press Play to stream live telemetry...", 14, h / 2);
      return;
    }

    const traces = [
      { key: "flow_lpm", color: "#38bdf8", max: 12, label: "Flow (L/min)" },
      { key: "pressure_bar", color: "#f59e0b", max: 35, label: "Pressure (bar)" },
      { key: "torque_nm", color: "#f43f5e", max: 65, label: "Torque (N·m)" },
      { key: "stator_temp_c", color: "#a855f7", max: 110, label: "Stator Temp (°C)" },
    ];

    const padX = 8;
    const padY = 14;
    const plotW = w - padX * 2;
    const plotH = h - padY * 2;

    for (const tr of traces) {
      ctx.strokeStyle = tr.color;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      this.series.forEach((pt, idx) => {
        const x = padX + (idx / (this.maxPoints - 1)) * plotW;
        const norm = Math.max(0, Math.min(1, (pt[tr.key] || 0) / tr.max));
        const y = padY + (1 - norm) * plotH;
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
  }
}
