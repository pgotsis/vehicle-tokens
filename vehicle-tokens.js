const moduleId = "vehicle-tokens";
const attacherId = "token-attacher";
const Token = foundry.canvas.placeables.Token;
const pending = new WeakMap();

Hooks.on("renderTokenConfig", (app, html) => {
  if (!game.user.isGM) return;
  const token = app.document;
  if (token.getFlag(attacherId, "parent")) {
    ui.notifications.warn("Detach the token before editing its configuration.");
    void app.close();
    return;
  }
  const main = html.querySelector('[data-tab="character"]') ?? html.querySelector(".window-content");
  if (!main || main.querySelector("[data-vehicle-token-config]")) return;
  const group = document.createElement("div");
  group.className = "form-group";
  group.dataset.vehicleTokenConfig = "";
  const label = document.createElement("label");
  label.textContent = "Vehicle Token";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.name = "flags.vehicle-tokens.vehicle";
  input.checked = !!token.getFlag(moduleId, "vehicle");
  group.append(label, input);
  main.append(group);
  for (const scale of html.querySelectorAll('input[name="texture.scaleX"], input[name="texture.scaleY"]')) scale.max = "10";
});

Hooks.on("renderTokenHUD", (app, html) => {
  const token = app.object;
  const left = html.querySelector(".col.left, .left");
  if (!left || !token?.document.isOwner || !token.document.getFlag(moduleId, "vehicle")) return;
  if (left.querySelector(".toggle-ride")) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "control-icon toggle-ride";
  button.addEventListener("click", async () => {
    try {
      await token.toggleRide();
      refreshRideButton(button, token);
    } catch (error) {
      console.error("Vehicle Tokens", error);
      ui.notifications.error(error.message);
    }
  });
  refreshRideButton(button, token);
  left.append(button);
});

function refreshRideButton(button, token) {
  const active = !!token.document.getFlag(moduleId, "active");
  button.classList.toggle("active", active);
  button.title = active ? "Detach riders" : "Attach riders";
  button.setAttribute("aria-label", button.title);
  button.innerHTML = active ? '<i class="fas fa-unlink"></i>' : '<i class="fas fa-link"></i>';
}

Hooks.on("preUpdateToken", (token, update, context) => {
  if (!token.flags[attacherId] || !["x", "y", "rotation", "elevation"].some(key => key in update)) return;
  context.animation = { ...context.animation, duration: game.settings.get(moduleId, "duration") };
});

Hooks.on("updateCombat", async (combat, update) => {
  if (game.users.activeGM?.id !== game.user.id || !game.settings.get(moduleId, "autoOnTurn")) return;
  if (!("turn" in update || "round" in update) || combat.scene !== canvas.scene) return;
  const previous = combat.scene?.tokens.get(combat.previous?.tokenId)?.object;
  const current = combat.combatant?.token?.object;
  if (previous === current) return;
  try {
    if (previous?.document.getFlag(moduleId, "vehicle") && previous.document.getFlag(moduleId, "active")) {
      await previous.toggleRide();
    }
    if (current?.document.getFlag(moduleId, "vehicle") && !current.document.getFlag(moduleId, "active")) {
      await current.toggleRide();
    }
  } catch (error) {
    console.error("Vehicle Tokens", error);
    ui.notifications.warn(error.message);
  }
});

Token.prototype.toggleRide = function () {
  if (!this.document.isOwner || !this.document.getFlag(moduleId, "vehicle")) return;
  if (!pending.has(this)) {
    pending.set(this, toggleRide(this).finally(() => pending.delete(this)));
  }
  return pending.get(this);
};

async function toggleRide(vehicle) {
  const api = globalThis.tokenAttacher;
  if (!api) throw new Error("Token Attacher must be active to attach riders.");
  const scene = vehicle.document.parent;
  const attached = vehicle.document.getFlag(attacherId, "attached")?.Token ?? [];
  if (attached.length) {
    const riders = attached.map(id => scene.tokens.get(id)?.object).filter(Boolean);
    if (riders.length) await api.detachElementsFromToken(riders, vehicle, true);
    await vehicle.document.update({ "flags.vehicle-tokens.active": false, "flags.token-attacher.animate": true });
    return false;
  }

  const mesh = vehicle.mesh;
  if (!mesh?.width || !mesh.height) return false;
  const transparency = game.settings.get(moduleId, "transparency");
  const alpha = transparency ? await loadAlpha(vehicle.document.texture.src) : null;
  const cos = Math.cos(mesh.rotation), sin = Math.sin(mesh.rotation);
  const riders = canvas.tokens.placeables.filter(token => {
    if (token === vehicle || !token.mesh || token.document.level !== vehicle.document.level) return false;
    const dx = token.mesh.x - mesh.x;
    const dy = token.mesh.y - mesh.y;
    const x = (dx * cos + dy * sin) / mesh.width + 0.5;
    const y = (dy * cos - dx * sin) / mesh.height + 0.5;
    if (x < 0 || x >= 1 || y < 0 || y >= 1) return false;
    return !alpha || alpha.getImageData(Math.floor(x * alpha.canvas.width), Math.floor(y * alpha.canvas.height), 1, 1).data[3] > 0;
  });
  if (!riders.length) {
    ui.notifications.info("No tokens overlap " + vehicle.document.name + ".");
    return false;
  }
  await api.attachElementsToToken(riders, vehicle);
  const animate = game.settings.get(moduleId, "animate");
  await scene.updateEmbeddedDocuments("Token", riders.map(token => ({
    _id: token.id,
    "flags.token-attacher.animate": animate
  })));
  await vehicle.document.update({ "flags.vehicle-tokens.active": true, "flags.token-attacher.animate": animate });
  return true;
}

async function loadAlpha(src) {
  const image = new Image();
  image.src = src;
  try {
    await image.decode();
    const element = document.createElement("canvas");
    element.width = image.naturalWidth;
    element.height = image.naturalHeight;
    const context = element.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    context.getImageData(0, 0, 1, 1);
    return context;
  } catch (error) {
    console.warn("Vehicle Tokens | Texture alpha could not be read", error);
    return null;
  }
}

Hooks.once("init", () => {
  const settings = {
    autoOnTurn: ["Automatically Toggle on Turn", "Attach or detach riders as combat turns change.", Boolean, true],
    transparency: ["Transparency Detection", "Exclude tokens over transparent parts of the vehicle.", Boolean, true],
    animate: ["Animate", "Animate attached riders and the vehicle.", Boolean, true],
    duration: ["Animation Duration", "Duration in milliseconds for vehicle movement animations.", Number, 250]
  };
  for (const [key, [name, hint, type, value]] of Object.entries(settings)) {
    game.settings.register(moduleId, key, { name, hint, type, default: value, scope: "world", config: true });
  }
});
