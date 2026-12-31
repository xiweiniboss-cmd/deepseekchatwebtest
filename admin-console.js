function lm(t, c) {
  var e = document.getElementById("lm");
  if (e) {
    e.textContent = t;
    e.style.color = c || "#ff8ba0";
  }
}
function esc(t) {
  return String(t || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}
function fmtT(t) {
  var d = new Date(t);
  return (
    d.getFullYear() +
    "-" +
    ("0" + (d.getMonth() + 1)).slice(-2) +
    "-" +
    ("0" + d.getDate()).slice(-2) +
    " " +
    ("0" + d.getHours()).slice(-2) +
    ":" +
    ("0" + d.getMinutes()).slice(-2)
  );
}
async function api(path, method = "GET", body, signal) {
  const init = { method, credentials: "same-origin", cache: "no-store", signal };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  try {
    const response = await fetch(path, init);
    const data = await response.json();
    if (!data || typeof data.ok !== "boolean") throw new Error("invalid response");
    if (!response.ok) return { ...data, ok:false, error:data.error || "请求失败，请刷新核对" };
    return data;
  } catch {
    return { ok:false, error:method === "GET" ? "读取失败，请重试" : "操作结果未确认，请刷新核对" };
  }
}
let loginBusy = false, usersRequest = 0;
async function doLogin() {
  if (adminReady || loginBusy) return;
  const field = document.getElementById("ki"), button = document.getElementById("goBtn");
  if (!field.value.trim()) return lm("请输入密码");
  ++usersRequest; // 忽略页面打开时仍在途的 Cookie 检查。
  loginBusy = field.disabled = button.disabled = true;
  lm("验证中…", "#9a9aa3");
  try {
    const login = api("/api/admin/login", "POST", { key:field.value.trim() });
    field.value = "";
    const result = await login;
    if (!result.ok) return lm(result.error || "密码错误");
    const users = await api("/api/admin/users");
    if (!users.ok || !Array.isArray(users.users)) return lm(users.error || "读取用户列表失败");
    enterAdmin(users);
  } finally {
    loginBusy = field.disabled = button.disabled = false;
  }
}
var adminReady = false, selectedPane = "ov";
var loadedPanes = Object.create(null);
function activatePane(id) {
  selectedPane = id;
  if (adminReady && window.monitorPane) window.monitorPane(id);
  if (!adminReady || loadedPanes[id]) return;
  loadedPanes[id] = true;
  if (id === "ov") { loadBalance(); loadPricing(); }
  if (id === "bn") { loadBlacklist(); loadBans(); }
  if (id === "sp") loadSysp();
  if (id === "votes") initReplyVotes();
  // 反馈保持手动按所选站点加载；离开再回来不覆盖未保存表单。
}
function enterAdmin(j) {
  if (adminReady) return;
  adminReady = true;
  document.getElementById("kb").style.display = "none";
  document.getElementById("mn").classList.remove("hd");
  applyUsers(j);
  // 对账有变动才重新取列表，同一轮登录只发起一次。
  api("/api/admin/reconcile", "POST").then(result => {
    if (result.ok && (result.settled || result.merged)) refreshUsers();
  });
  activatePane(selectedPane);
  if (typeof syncNavPill === "function") {
    syncNavPill(true);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(function () { syncNavPill(true); });
    }
  }
}
function applyUsers(data) {
  DELC = data.deleted || null;
  showUsers(data.users, data.cleanup);
}
async function refreshUsers({ quiet = false } = {}) {
  const request = ++usersRequest;
  const data = await api("/api/admin/users");
  if (request !== usersRequest) return;
  if (!data.ok || !Array.isArray(data.users)) {
    if (!quiet) alert(data.error || "用户列表未刷新，请稍后重试");
    return false;
  }
  applyUsers(data);
  return true;
}
function modelLabel(model) {
  if (model === "deepseek-v4-flash") return "V4.1 Flash";
  if (model === "deepseek-v4-pro") return "V4 Pro";
  return model || "模型未知";
}
const accounts = new Map();
var allUsersList = [];
var allCleanupList = [];
function userAvatarChar(name) {
  var s = String(name || "?").trim();
  return s ? s.charAt(0).toUpperCase() : "?";
}
function renderUsersList() {
  var searchEl = document.getElementById("userSearch");
  var sortEl = document.getElementById("userSort");
  var q = searchEl && searchEl.value ? searchEl.value.trim().toLowerCase() : "";
  var mode = sortEl && sortEl.value ? sortEl.value : "default";
  var list = allUsersList.slice();
  if (q) {
    list = list.filter(function (u) {
      return String(u.username || "").toLowerCase().indexOf(q) !== -1 ||
        String(u.model || "").toLowerCase().indexOf(q) !== -1 ||
        (u.model && modelLabel(u.model).toLowerCase().includes(q)) ||
        String(u.ip || "").toLowerCase().indexOf(q) !== -1;
    });
  }
  if (mode === "active") list.sort(function (a, b) { return (+b.lastT || 0) - (+a.lastT || 0); });
  else if (mode === "cost") list.sort(function (a, b) { return (+b.cost || 0) - (+a.cost || 0); });
  else if (mode === "convs") list.sort(function (a, b) { return (+b.convs || 0) - (+a.convs || 0); });
  else if (mode === "cards") list.sort(function (a, b) { return (+b.resetCards || 0) - (+a.resetCards || 0); });

  var h = "";
  if (!allUsersList.length && !allCleanupList.length) h = '<div class="card empty-state">暂无注册用户</div>';
  else if (allUsersList.length && !list.length && !allCleanupList.length) h = '<div class="card empty-state">没有匹配筛选条件的用户</div>';
  for (var i = 0; i < list.length; i++) {
    var u = list[i];
    var tk = u.cost;
    h +=
      '<div class="card ucard" data-u="' +
      esc(u.username) +
      '"><div class="row"><div style="min-width:0"><div class="ucard-head"><span class="ucard-avatar" aria-hidden="true">' +
      esc(userAvatarChar(u.username)) +
      '</span><div class="ucard-ident"><div class="ucard-name-row"><b>' +
      esc(u.username) +
      '</b><span class="ucard-pill">' +
      (+u.convs || 0) +
      ' 个对话</span>' +
      (u.model ? '<span class="ucard-pill">' + esc(modelLabel(u.model)) + "</span>" : "") +
      '</div><div class="sm meta">IP ' +
      esc(u.ip || "--") +
      " · 活跃 " +
      (u.lastT ? fmtT(u.lastT) : "--") +
      '</div></div></div><div class="ucard-metrics"><span class="cost">消耗 ' +
      fmtCost(tk) +
      (u.est ? ' <span class="tg">含估算</span>' : "") +
      (u.search ? ' <span class="sm">· 搜索 ' + (+u.search || 0) + " 次</span>" : "") +
      '</span><span class="card-stock">重置卡剩余 ' +
      (Number.isSafeInteger(u.resetCards) ? u.resetCards : "—") +
      ' 张</span></div></div><div class="acts"><button class="bv" data-u="' +
      esc(u.username) +
      '" data-a="v">查看</button><button class="grant-button" data-u="' +
      esc(u.username) +
      '" data-a="card">重置卡数量</button><button class="bd" data-u="' +
      esc(u.username) +
      '" data-a="f">封禁</button><button class="bd" data-u="' +
      esc(u.username) +
      '" data-a="b">拉黑</button><button class="bd" data-u="' +
      esc(u.username) +
      '" data-a="d">删除</button></div></div></div>';
  }
  allCleanupList.forEach(function (x, idx) {
    h += '<div class="card cleanup-card"><div class="row"><div style="min-width:0"><b>' +
      esc(x.username) + '</b> <span class="ucard-pill">' + esc(x.generation) + '</span>' +
      '<div class="sm" style="margin-top:4px">' +
      (x.state === "running" ? "正在清理，请稍后刷新" : "已退役，清理未确认") +
      '</div></div>' +
      (x.state === "running" ? "" : '<button class="bd" data-clean="' + idx + '">重试清理</button>') +
      '</div></div>';
  });
  document.getElementById("ul").innerHTML = h;
  document.getElementById("ul").querySelectorAll("[data-clean]").forEach(function (b) {
    b.onclick = async function () {
      var x = allCleanupList[+b.getAttribute("data-clean")];
      b.disabled = true;
      try {
        var j = await api("/api/admin/delete-user", "POST", {user: x.username, generations: {[x.username]: x.generation}, cleanupOnly: true});
        if (!j.ok) alert(j.error || "清理结果未确认");
        await refreshUsers();
      } catch { alert("清理结果未确认，请刷新核对"); }
      finally { b.disabled = false; }
    };
  });
  userSelection.bind();
  for (const button of document.getElementById("ul").querySelectorAll("button[data-a]")) {
    const user = accounts.get(button.dataset.u);
    button.onclick = () => {
      if (!user || accounts.get(user.username) !== user) return;
      switch (button.dataset.a) {
        case "v": return viewConvs(user.username);
        case "card": return openGrant([user.username], false);
        case "b": return blockUsers([user]);
        case "f": return banUsers([user]);
        case "d": return removeUsers([user]);
      }
    };
  }
}
function showUsers(us, cleanup) {
  allUsersList = Array.isArray(us) ? us : [];
  allCleanupList = Array.isArray(cleanup) ? cleanup : [];
  accounts.clear();
  for (const user of allUsersList) accounts.set(user.username, user);
  // 同名重建、登录设备或 IP 变化后，需要管理员重新勾选。
  for (const [name, previous] of userSelection.selected) {
    const current = accounts.get(name);
    if (!current || current.generation !== previous.generation ||
        current.ip !== previous.ip || current.dev !== previous.dev) userSelection.selected.delete(name);
  }
  if (viewedAccount && accounts.get(viewedAccount.username)?.generation !== viewedAccount.generation)
    closeConversationView();
  var badge = document.getElementById("navBadgeUs");
  if (badge) badge.textContent = allUsersList.length ? String(allUsersList.length) : "";
  showSummary(allUsersList);
  renderUsersList();
}
let messageViewRequest = 0, viewedAccount = null;
function closeConversationView() {
  ++messageViewRequest;
  viewedAccount = null;
  document.getElementById("cvBox").classList.add("hd");
  document.getElementById("mt").classList.add("hd");
  for (const id of ["ct", "cl", "mt", "ml"]) document.getElementById(id).textContent = "";
}
async function viewConvs(u) {
  closeConversationView();
  const version = messageViewRequest;
  viewedAccount = accounts.get(u);
  document.getElementById("cvBox").classList.remove("hd");
  const title = document.getElementById("ct");
  title.classList.remove("hd");
  title.textContent = u + " 的对话";
  const cl = document.getElementById("cl");
  cl.textContent = "正在加载…";
  document.getElementById("cvBox").scrollIntoView();
  const j = await api("/api/admin/user-convs?user=" + encodeURIComponent(u));
  if (version !== messageViewRequest) return;
  if (!j.ok || !Array.isArray(j.convs)) {
    cl.textContent = j.error || "读取失败，请重试";
    return;
  }
  var h = "";
  if (!j.convs.length) h = '<div class="card">无对话</div>';
  for (var i = 0; i < j.convs.length; i++) {
    var c = j.convs[i];
    var lv = c.think === true ? "深度思考" : c.think || "关闭";
    var tags = c.web ? ' <span class="tg2">🌐联网</span>' : "";
    h +=
      '<div class="card"><div class="row"><div><b>' +
      esc(c.title) +
      "</b>" +
      tags +
      '<br><span class="sm">' +
      esc("⚡推理强度：" + lv) +
      '</span><br><span class="sm">' +
      (c.t ? fmtT(c.t) : "--") +
      '</span></div><button class="bv" data-u="' +
      esc(u) +
      '" data-c="' +
      esc(c.id) +
      '">查看内容</button></div></div>';
  }
  cl.innerHTML = h;
  var bs = cl.querySelectorAll("button[data-c]");
  for (var k = 0; k < bs.length; k++) {
    bs[k].onclick = function () {
      viewMsgs(this.getAttribute("data-u"), this.getAttribute("data-c"));
    };
  }
}
function adminMessageText(content) {
  if (!Array.isArray(content)) return String(content == null ? "" : content);
  return content.map(function (p) {
    if (!p) return "";
    if (p.type === "text") return String(p.text == null ? "" : p.text);
    return p.type === "image_url" ? "[图片]" : "";
  }).join("");
}
async function copyAdminMessage(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
  }
  var input = document.createElement("textarea");
  input.value = text;
  input.readOnly = true;
  input.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.appendChild(input);
  try {
    input.focus({ preventScroll: true });
    input.select();
    input.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch (e) {
    return false;
  } finally {
    input.remove();
  }
}
function renderAdminMessage(message, index) {
  var role = message.role === "user" ? "user" : "assistant";
  var text = adminMessageText(message.content);
  var card = document.createElement("article");
  card.className = "msg " + role;
  var head = document.createElement("div");
  head.className = "admin-msg-head";
  var label = document.createElement("span");
  label.className = "rl";
  label.textContent = (role === "user" ? "用户" : "AI") +
    (message.t ? "　" + fmtT(message.t) : "");
  var button = document.createElement("button");
  button.className = "bv";
  button.type = "button";
  button.textContent = "复制内容";
  button.disabled = !text;
  var status = document.createElement("span");
  status.className = "admin-msg-status";
  status.setAttribute("role", "status");
  button.onclick = async function () {
    status.textContent = "";
    status.textContent = (await copyAdminMessage(text))
      ? "已复制" : "复制失败，可长按选择正文";
  };
  head.append(label, button, status);
  var body = document.createElement("div");
  body.className = "admin-msg-body";
  body.id = "admin-msg-body-" + index;
  // Keep the original for clipboard/expansion; collapsed cards do not mount megabytes of text.
  var prefix = text.slice(0, 800), rows = prefix.split("\n", 13);
  var shortened = text.length > 800 || rows.length > 12;
  var preview = shortened ? rows.slice(0, 12).join("\n").replace(/[\uD800-\uDBFF]$/, "") + "…" : text;
  body.textContent = preview || "（空消息）";
  card.append(head, body);
  if (shortened) {
    body.classList.add("is-shortened");
    var toggle = document.createElement("button");
    toggle.className = "bv admin-msg-toggle";
    toggle.type = "button";
    toggle.textContent = "展开全文";
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("aria-controls", body.id);
    toggle.onclick = function () {
      var collapsed = body.classList.toggle("is-shortened");
      body.textContent = collapsed ? preview : text;
      toggle.setAttribute("aria-expanded", String(!collapsed));
      toggle.textContent = collapsed ? "展开全文" : "收起";
    };
    card.appendChild(toggle);
  }
  return card;
}
async function viewMsgs(u, id) {
  var version = ++messageViewRequest;
  var title = document.getElementById("mt");
  var list = document.getElementById("ml");
  title.classList.remove("hd");
  title.textContent = "对话内容";
  list.textContent = "正在加载…";
  title.scrollIntoView();
  try {
    var response = await api("/api/admin/conv?user=" +
      encodeURIComponent(u) + "&id=" + encodeURIComponent(id));
    if (version !== messageViewRequest) return;
    if (!response.ok) {
      list.textContent = response.error || "读取失败，请重试";
      return;
    }
    var fragment = document.createDocumentFragment();
    (Array.isArray(response.messages) ? response.messages : []).forEach(function (m, i) {
      if (m && typeof m === "object") fragment.appendChild(renderAdminMessage(m, i));
    });
    if (!fragment.firstChild) {
      list.textContent = "这段对话没有已保存的消息";
      return;
    }
    list.replaceChildren(fragment);
  } catch (e) {
    if (version === messageViewRequest) list.textContent = "读取失败，请重试";
  }
}
const batchLimit = 100;
let moderationBusy = false;
async function runModeration(action) {
  if (moderationBusy) return;
  moderationBusy = true;
  const selector = "#bDelU, #bBanU, #bBlkU, #bDelBlkU, #bUnbB, #bUnbBan, .ucard .bd, .bcard button, .bancard button";
  const buttons = document.querySelectorAll(selector);
  buttons.forEach(button => { button.disabled = true; });
  try {
    await action();
  } finally {
    moderationBusy = false;
    buttons.forEach(button => { button.disabled = false; });
  }
}
// 先完整确认一批，再继续下一批。任何结果不明的写入都不自动重试。
async function writeList(path, method, field, rows, label) {
  for (let start = 0; start < rows.length; start += batchLimit) {
    const batch = rows.slice(start, start + batchLimit);
    const result = await api(path, method, { [field]:batch });
    if (!result.ok || result.applied !== batch.length) {
      const applied = start + (Number.isInteger(result.applied) ? result.applied : 0);
      alert(label + "仅确认 " + applied + "/" + rows.length + " 条。" +
        (result.error || "操作结果未确认，请刷新名单核对。"));
      return false;
    }
  }
  return true;
}
function userLabel(users) {
  return users.length === 1 ? users[0].username : users.length + " 个用户";
}
function blockItems(users, reason) {
  const items = new Map();
  for (const { username, ip, dev } of users) {
    if (ip) items.set("ip:" + ip, { type:"ip", value:ip, username, reason });
    if (dev) items.set("device:" + dev, { type:"device", value:dev, username, reason });
  }
  return [...items.values()];
}
function checkDelete(users) {
  if (users.length > batchLimit) {
    alert("一次最多删除 " + batchLimit + " 个用户，请分批选择。");
    return false;
  }
  if (users.some(user => !user.generation)) {
    alert("账号信息不完整，请刷新后重新选择。");
    return false;
  }
  return true;
}
async function deleteAccounts(users, blocked = false) {
  const generations = Object.fromEntries(users.map(user => [user.username, user.generation]));
  const data = await api("/api/admin/delete-user", "POST", { users:Object.keys(generations), generations });
  if (!data.ok) alert((blocked ? "拉黑已完成。" : "") + (data.error || "删除结果未确认，请刷新核对"));
  userSelection.clear();
  await refreshUsers();
}
function removeUsers(users) {
  if (!checkDelete(users) || !confirm("删除 " + userLabel(users) + " 及所有记录？不可恢复！")) return;
  return runModeration(() => deleteAccounts(users));
}
function blockUsers(users, remove = false) {
  if (remove && !checkDelete(users)) return;
  const missing = users.filter(user => !user.ip && !user.dev);
  if (missing.length) {
    alert(missing.map(user => user.username).join("、") + " 无 IP 或设备记录，未执行拉黑或删除，请重新选择。");
    return;
  }
  const label = userLabel(users);
  const reason = prompt((remove ? "删除并拉黑 " : "拉黑 ") + label + " 的理由（可空）", "");
  if (reason === null) return;
  if (remove && !confirm("拉黑并删除 " + label + " 及所有记录？删除后不可恢复！")) return;
  const items = blockItems(users, reason.trim().slice(0, 100));
  return runModeration(async () => {
    const ok = await writeList("/api/admin/blacklist", "POST", "items", items,
      remove ? "未删除账号，拉黑" : "拉黑");
    if (ok && remove) await deleteAccounts(users, true);
    else if (ok) alert("已拉黑 " + items.length + " 条 IP 或设备记录");
    await loadBlacklist();
  });
}
const banDurations = [1, 3, 5, 30, 365];
function banUsers(users) {
  const choices = banDurations.map((days, i) => (i + 1) + ". " + days + " 天").join("\n");
  const choice = prompt("封禁 " + userLabel(users) + "，请选择时长。\n" + choices +
    "\n已有 IP 和设备会同步拉黑，账号解封后仍需单独解除拉黑。", "1");
  if (choice === null) return;
  if (!/^[1-5]$/.test(choice.trim())) return alert("请输入 1-5");
  const days = banDurations[Number(choice) - 1];
  const input = prompt("封禁理由（可空）", "");
  if (input === null) return;
  const reason = input.trim().slice(0, 100);
  const bans = users.map(({username}) => ({username, days, reason}));
  const items = blockItems(users, reason);
  return runModeration(async () => {
    const banned = await writeList("/api/admin/ban", "POST", "bans", bans, "封禁");
    if (banned) {
      const summary = "已封禁 " + userLabel(users) + " " + days + " 天";
      if (await writeList("/api/admin/blacklist", "POST", "items", items, summary + "，同步拉黑"))
        alert(summary + (items.length ? "，已同步拉黑 " + items.length + " 条 IP 或设备记录" : "，无 IP 或设备记录"));
    }
    await Promise.all([loadBans(), banned && items.length && loadBlacklist()]);
  });
}
function liftBlocks(items) {
  if (!items.length) return alert("请先点选");
  if (!confirm("解除拉黑 " + (items.length === 1 ? items[0].value : items.length + " 条记录") + "？")) return;
  return runModeration(async () => {
    if (await writeList("/api/admin/blacklist", "DELETE", "items", items, "解除拉黑")) {
      for (const item of items) blockSelection.selected.delete(item.type + ":" + item.value);
      blockSelection.bind();
    }
    await loadBlacklist();
  });
}
function liftBans(names) {
  if (!names.length) return alert("请先点选");
  if (!confirm("解除封禁 " + (names.length === 1 ? names[0] : names.length + " 个账号") +
      "？已拉黑的 IP 和设备需单独解除。")) return;
  return runModeration(async () => {
    if (await writeList("/api/admin/ban", "DELETE", "usernames", names, "解除封禁")) {
      for (const name of names) banSelection.selected.delete(name);
      banSelection.bind();
    }
    await loadBans();
  });
}
function pulseValue(el) {
  if (!el || !el.classList || typeof el.offsetWidth === "undefined") return;
  el.classList.remove("v-pop");
  void el.offsetWidth;
  el.classList.add("v-pop");
}
const listRequests = {blacklist:0, bans:0};
const listCounts = {blacklist:0, bans:0};
function loadBlacklist() { return loadModerationList("blacklist"); }
function loadBans() { return loadModerationList("bans"); }
async function loadModerationList(name) {
  const version = ++listRequests[name];
  const status = document.getElementById(name + "Status");
  status.textContent = "正在加载…";
  const result = await api("/api/admin/" + name);
  if (version !== listRequests[name]) return;
  if (!result.ok || !Array.isArray(result.list)) {
    status.textContent = (result.error || "读取失败") + "。列表未更新，请刷新重试。";
    loadedPanes.bn = false;
    return;
  }
  status.textContent = result.incomplete ? "部分记录无法读取，名单不完整。" : "";
  listCounts[name] = result.list.length;
  const count = listCounts.bans + listCounts.blacklist;
  document.getElementById("navBadgeBn").textContent = count ? String(count) : "";
  const bans = name === "bans";
  const fragment = document.createDocumentFragment();
  if (!result.list.length && !result.incomplete)
    fragment.append(node("div", bans ? "封禁名单为空" : "黑名单为空", "card empty-state"));
  for (const entry of result.list) {
    const card = node("div", "", bans ? "card bancard" : "card bcard");
    const row = node("div", "", "row");
    const details = node("div", "", "entry-details");
    const button = node("button", "解除", "bv");
    if (bans) {
      card.dataset.u = entry.username;
      details.append(node("span", "封禁 " + entry.days + " 天", "entry-tag ban"),
        node("b", entry.username), node("div", "解封时间 " + fmtT(entry.until), "sm"));
      button.onclick = () => liftBans([entry.username]);
    } else {
      const {type, value} = entry;
      card.dataset.t = type;
      card.dataset.v = value;
      const time = entry.t ? fmtT(entry.t) : "时间未知";
      details.append(node("span", type === "ip" ? "IP" : "设备", type === "ip" ? "entry-tag ip" : "entry-tag dev"),
        node("b", value), node("div", (entry.username || "--") + " · " + time, "sm"));
      button.onclick = () => liftBlocks([{type, value}]);
    }
    if (entry.reason) details.append(node("span", "理由 " + entry.reason, "entry-reason"));
    row.append(details, button);
    card.append(row);
    fragment.append(card);
  }
  document.getElementById(bans ? "banl" : "bl").replaceChildren(fragment);
  (bans ? banSelection : blockSelection).bind();
}
document.getElementById("cvClose").onclick = closeConversationView;
document.getElementById("goBtn").onclick = doLogin;
document.getElementById("rfBtn").onclick = () => refreshUsers();
document.getElementById("blBtn").onclick = loadBlacklist;
var pwToggle = document.getElementById("pwToggle");
if (pwToggle) {
  pwToggle.onclick = function () {
    var input = document.getElementById("ki");
    if (!input) return;
    var show = input.type === "password";
    input.type = show ? "text" : "password";
    pwToggle.title = show ? "隐藏密码" : "显示密码";
    pwToggle.setAttribute("aria-pressed", String(show));
  };
}
var userSearchEl = document.getElementById("userSearch");
if (userSearchEl) userSearchEl.addEventListener("input", renderUsersList);
var userSortEl = document.getElementById("userSort");
if (userSortEl) userSortEl.addEventListener("change", renderUsersList);
var quickUsersBtn = document.getElementById("quickUsersBtn");
if (quickUsersBtn) {
  quickUsersBtn.onclick = function () {
    var tab = document.querySelector && document.querySelector('#tabs .tab[data-p="us"]');
    if (tab) tab.click();
  };
}
var quickRefreshAllBtn = document.getElementById("quickRefreshAllBtn");
if (quickRefreshAllBtn) {
  quickRefreshAllBtn.onclick = function () {
    loadBalance();
    refreshUsers();
  };
}
var DELC = null;
function showSummary(us) {
  var tot = 0, est = false, sr = 0, cv = 0;
  var dc = DELC && +DELC.cost > 0 ? +DELC.cost : 0;
  tot += dc;
  for (var i = 0; i < us.length; i++) {
    tot += +us[i].cost || 0;
    if (us[i].est) est = true;
    sr += +us[i].search || 0;
    cv += +us[i].convs || 0;
  }
  var costEl = document.getElementById("sumCost");
  var usersEl = document.getElementById("sumUsers");
  var searchEl = document.getElementById("sumSearch");
  costEl.textContent = fmtCost(tot);
  document.getElementById("sumNote").textContent = (est ? "含旧记录估算" : "按记账时价格") + (dc ? "，含已删用户 " + fmtCost(dc) : "");
  usersEl.textContent = us.length + " 人";
  document.getElementById("sumConvs").textContent = cv + " 个对话";
  searchEl.textContent = sr;
  pulseValue(costEl);
  pulseValue(usersEl);
  pulseValue(searchEl);
}
function syncNavPill(immediate) {
  var tb = document.getElementById("tabs");
  var thumb = document.getElementById("navPillThumb");
  if (!tb || !thumb || typeof tb.getBoundingClientRect !== "function" || typeof tb.querySelector !== "function") return;
  var active = tb.querySelector(".tab.on");
  if (!active || typeof active.getBoundingClientRect !== "function") return;
  var hostRect = tb.getBoundingClientRect();
  var rect = active.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  var x = rect.left - hostRect.left + (tb.scrollLeft || 0);
  var y = rect.top - hostRect.top + (tb.scrollTop || 0);
  if (immediate && thumb.style) thumb.style.transition = "none";
  if (thumb.style && thumb.style.setProperty) {
    thumb.style.setProperty("--nav-x", x.toFixed(1) + "px");
    thumb.style.setProperty("--nav-y", y.toFixed(1) + "px");
    thumb.style.setProperty("--nav-w", rect.width.toFixed(1) + "px");
    thumb.style.setProperty("--nav-h", rect.height.toFixed(1) + "px");
  }
  if (thumb.dataset) thumb.dataset.ready = "true";
  if (immediate && thumb.style) {
    void thumb.offsetWidth;
    thumb.style.transition = "";
  }
}
(function () {
  var tb = document.getElementById("tabs");
  var tbEnd = function () { tb.classList.toggle("end", tb.scrollLeft + tb.clientWidth >= tb.scrollWidth - 4); };
  tb.addEventListener("scroll", tbEnd);
  window.addEventListener("resize", function () { tbEnd(); syncNavPill(true); });
  setTimeout(function () { tbEnd(); syncNavPill(true); }, 0);
  var ts = document.querySelectorAll("#tabs .tab");
  for (var i = 0; i < ts.length; i++) {
    ts[i].onclick = function () {
      var id = this.getAttribute("data-p");
      for (var k = 0; k < ts.length; k++) ts[k].classList.toggle("on", ts[k] === this);
      var ps = document.querySelectorAll(".pane");
      for (const pane of ps) pane.classList.toggle("on", pane.id === "p_" + id);
      activatePane(id);
      syncNavPill(false);
      try { sessionStorage.setItem("ds_admin_tab", id); } catch (e) {}
      try { this.scrollIntoView({ inline: "nearest", block: "nearest" }); } catch (e) {}
      if (window.scrollTo) window.scrollTo(0, 0);
    };
  }
  try {
    var last = sessionStorage.getItem("ds_admin_tab");
    if (last) { var b = document.querySelector('#tabs .tab[data-p="' + last + '"]'); if (b) b.click(); }
  } catch (e) {}
})();
var PR_IDS = { pr_fh: "flash_hit", pr_fi: "flash_miss", pr_fo: "flash_out", pr_ph: "pro_hit", pr_pi: "pro_miss", pr_po: "pro_out", pr_pk: "peak_mult", pr_sr: "search" };
let pricingDefaults = null;
function fillRates(pricing) {
  for (const [id, key] of Object.entries(PR_IDS)) document.getElementById(id).value = pricing[key];
}
function fillPricing(pricing) {
  fillRates(pricing);
  document.getElementById("pr_hd").value = (pricing.holidays || []).join(",");
}
function lockPricing(locked) {
  for (const id of [...Object.keys(PR_IDS), "pr_hd", "prSave", "prDef"])
    document.getElementById(id).disabled = locked;
}
function fmtCost(c) {
  c = +c || 0;
  return "¥" + (c > 0 && c < 0.01 ? c.toFixed(4) : c.toFixed(2));
}
async function loadPricing() {
  lockPricing(true);
  const status = document.getElementById("prMsg");
  status.textContent = "加载中…";
  const data = await api("/api/admin/pricing");
  if (!data.ok || !data.pricing || !data.defaults) {
    loadedPanes.ov = false;
    status.textContent = "价格未载入，请重新打开概览重试";
    return;
  }
  loadedPanes.ov = true;
  pricingDefaults = data.defaults;
  fillPricing(data.pricing);
  document.getElementById("defaultPeak").textContent = "默认 " + pricingDefaults.peak_mult + " 倍";
  status.textContent = "";
  lockPricing(false);
}
document.getElementById("prDef").onclick = function () {
  if (!pricingDefaults) return;
  fillRates(pricingDefaults);
  const status = document.getElementById("prMsg");
  status.textContent = "已填入默认价，保留节假日，保存后生效";
  status.style.color = "#9a9aa3";
};
document.getElementById("prSave").onclick = async function () {
  if (this.disabled || !pricingDefaults) return;
  const status = document.getElementById("prMsg");
  const body = { holidays:document.getElementById("pr_hd").value };
  for (const [id, key] of Object.entries(PR_IDS)) {
    const field = document.getElementById(id);
    const value = field.value.trim();
    if (!value || !Number.isFinite(Number(value)) || Number(value) < (key === "peak_mult" ? 1 : 0)) {
      status.textContent = key === "peak_mult" ? "高峰时段倍数不能小于 1" : "请填写非负数字";
      status.style.color = "#fb7185";
      field.focus();
      return;
    }
    body[key] = value;
  }
  lockPricing(true);
  status.textContent = "保存中…";
  const data = await api("/api/admin/pricing", "POST", body);
  lockPricing(false);
  if (!data.ok || !data.pricing) {
    status.textContent = data.error || "保存失败，请刷新核对";
    status.style.color = "#fb7185";
    return;
  }
  fillPricing(data.pricing);
  const bad = data.badHolidays || [];
  status.textContent = "已保存，以后的对话按新价格记账" +
    (bad.length ? "。以下日期不合法，已忽略 " + bad.join("、") : "");
  status.style.color = bad.length ? "#f5b544" : "#2dd4bf";
  await refreshUsers();
};
let balanceRequest = 0;
async function loadBalance() {
  const request = ++balanceRequest;
  var el = document.getElementById("balInfo");
  el.textContent = "查询中…";
  var j = await api("/api/admin/balance");
  if (request !== balanceRequest) return;
  var balEl = document.getElementById("balV");
  if (!j.ok || !j.balances?.length) balEl.textContent = "--";
  const keyState = document.getElementById("keyState");
  if (keyState.dataset) keyState.dataset.state = j.ok && j.is_available ? "ok" : "warn";
  keyState.textContent = j.ok ? (j.is_available ? "API 密钥有效 · 余额可用" : "API 密钥有效 · 余额不足") :
    /401/.test(j.error) ? "API 密钥无效" : /未配置/.test(j.error) ? "未配置 API 密钥" : "暂时无法验证 API 密钥";
  if (!j.ok) {
    el.textContent = j.error || "查询失败";
    return;
  }
  if (!j.balances?.length) {
    el.textContent = "无余额信息";
    return;
  }
  var b0 = j.balances[0];
  balEl.textContent = (b0.currency === "CNY" ? "¥" : b0.currency + " ") + b0.total;
  pulseValue(balEl);
  el.textContent = "充值 " + b0.topped + " / 赠送 " + b0.granted + (j.is_available ? "" : "（余额不足）");
}
document.getElementById("balBtn").onclick = loadBalance;
function syncSyspCount() {
  var field = document.getElementById("sysp");
  var counter = document.getElementById("syspCount");
  if (!field || !counter) return;
  counter.textContent = String((field.value || "").length) + " / 4000 字";
}
var syspInput = document.getElementById("sysp");
if (syspInput) syspInput.addEventListener("input", syncSyspCount);
const syspSave = document.getElementById("syspSave");
const syspLoad = document.getElementById("syspLoad");
const syspStatus = document.getElementById("syspMsg");
async function loadSysp() {
  if (syspLoad.disabled) return;
  syspInput.disabled = syspSave.disabled = syspLoad.disabled = true;
  syspStatus.textContent = "加载中…";
  syspStatus.style.color = "";
  const data = await api("/api/admin/sysprompt");
  syspLoad.disabled = false;
  if (!data.ok || typeof data.prompt !== "string") {
    loadedPanes.sp = false;
    syspStatus.textContent = "提示词未载入，请点重新加载";
    return;
  }
  loadedPanes.sp = true;
  syspInput.value = data.prompt;
  syncSyspCount();
  syspStatus.textContent = data.prompt ? "当前已设置预设提示词" : "当前未设置";
  syspInput.disabled = syspSave.disabled = false;
}
syspSave.onclick = async function () {
  if (syspSave.disabled) return;
  const prompt = syspInput.value.trim().slice(0, 4000);
  syspInput.disabled = syspSave.disabled = syspLoad.disabled = true;
  syspStatus.textContent = "保存中…";
  const data = await api("/api/admin/sysprompt", "POST", {prompt});
  syspInput.disabled = syspSave.disabled = syspLoad.disabled = false;
  if (data.ok) {
    syspInput.value = prompt;
    syncSyspCount();
    syspStatus.textContent = prompt ? "已保存，即刻生效" : "已清空，预设提示词关闭";
    syspStatus.style.color = "#2dd4bf";
  } else {
    syspStatus.textContent = data.error || "保存失败";
    syspStatus.style.color = "#fb7185";
  }
};
syspLoad.onclick = loadSysp;
document.getElementById("banBtn").onclick = loadBans;
// 搜索只改变用户卡片的可见范围。名单刷新才清除已不存在的选择。
function makeSelection(id, container, selector, read, onCount, disabled = () => false) {
  const selected = new Map();
  const cards = () => document.getElementById(container).querySelectorAll(selector);
  function update() {
    const n = selected.size;
    const status = document.getElementById("sel" + id + "Count");
    status.textContent = n ? "已选 " + n + (id === "U" ? " 个" : " 条") : "";
    if (onCount) onCount(n);
  }
  function clear() {
    selected.clear();
    for (const card of cards()) card.classList.remove("sel");
    update();
  }
  function bind() {
    const visible = new Set();
    for (const card of cards()) {
      const [key, value] = read(card.dataset);
      visible.add(key);
      card.classList.toggle("sel", selected.has(key));
      card.onclick = event => {
        if (disabled() || event.target.closest("button,a")) return;
        if (selected.has(key)) selected.delete(key);
        else selected.set(key, value);
        card.classList.toggle("sel", selected.has(key));
        update();
      };
    }
    if (id !== "U") for (const key of selected.keys()) {
      if (!visible.has(key)) selected.delete(key);
    }
    update();
  }
  document.getElementById("bSel" + id).onclick = () => {
    if (disabled()) return;
    selected.clear();
    for (const card of cards()) {
      const [key, value] = read(card.dataset);
      selected.set(key, value);
      card.classList.add("sel");
    }
    update();
  };
  document.getElementById("bCan" + id).onclick = () => { if (!disabled()) clear(); };
  return { selected, bind, clear, update };
}
const userSelection = makeSelection("U", "ul", ".ucard",
  ({u}) => [u, accounts.get(u)], n => { document.getElementById("bGrantU").disabled = !n; },
  () => moderationBusy);
const banSelection = makeSelection("Ban", "banl", ".bancard", ({u}) => [u, u], null, () => moderationBusy);
const blockSelection = makeSelection("B", "bl", ".bcard",
  ({t, v}) => [t + ":" + v, {type:t, value:v}], null, () => moderationBusy);
function withSelectedUsers(action) {
  return () => {
    const users = [...userSelection.selected.values()];
    if (!users.length) return alert("请先点选用户卡片");
    return action(users);
  };
}
document.getElementById("bBanU").onclick = withSelectedUsers(banUsers);
document.getElementById("bBlkU").onclick = withSelectedUsers(blockUsers);
document.getElementById("bDelU").onclick = withSelectedUsers(removeUsers);
document.getElementById("bDelBlkU").onclick = withSelectedUsers(users => blockUsers(users, true));
document.getElementById("bUnbB").onclick = () => liftBlocks([...blockSelection.selected.values()]);
document.getElementById("bUnbBan").onclick = () => liftBans([...banSelection.selected.keys()]);
let feedbackItems = [];
var feedbackBusy = false;
var feedbackIncomplete = false;
const feedbackErrors = new Map();
function feedbackMessage(text, warning) {
  var status = document.getElementById("feedbackStatus");
  const partial = feedbackIncomplete ? "列表不完整，部分反馈读取失败，请重新加载。" : "";
  status.textContent = text + partial;
  status.classList.toggle("warning", !!warning || feedbackIncomplete);
}
function setFeedbackBusy(busy) {
  feedbackBusy = busy;
  for (var id of ["fbBtn", "fbSite", "bSelF", "bCanF"]) {
    document.getElementById(id).disabled = busy;
  }
  feedbackSelection.update();
}
const feedbackSelection = makeSelection("F", "fl", ".fcard", ({id}) => [id, id],
  n => { document.getElementById("bDelF").disabled = feedbackBusy || !n; }, () => feedbackBusy);
var grantDialog = document.getElementById("grantDialog");
var grantNumber = document.getElementById("grantNumber");
var grantConfirm = document.getElementById("grantConfirm");
var grantCancel = document.getElementById("grantCancel");
var grantResult = document.getElementById("grantResult");
var grantTargets = [], granting = false, grantBatch = false;
function grantPreview() {
  var count = grantNumber.valueAsNumber;
  var valid = Number.isSafeInteger(count) && count >= 0 && /^[0-9]+$/.test(grantNumber.value);
  if (grantBatch) {
    var total = count * grantTargets.length;
    valid = valid && count > 0 && Number.isSafeInteger(total)
      && grantTargets.every(t => Number.isSafeInteger(t.issued + count));
    grantConfirm.disabled = !valid;
    grantResult.textContent = valid
      ? grantTargets.length + " 人，每人 " + count + " 张，共 " + total + " 张。"
      : "请输入有效的正整数。";
    return;
  }
  var target = grantTargets[0], delta = count - target.remaining;
  valid = valid && Number.isSafeInteger(target.issued + Math.max(0,delta));
  grantDialog.toggleAttribute("data-reducing", valid && delta < 0);
  grantConfirm.disabled = !valid || delta === 0;
  grantConfirm.textContent = valid && delta < 0 && count === 0 ? "确认清空" : "保存修改";
  grantResult.textContent = !valid ? "请输入 0 或正整数。"
    : delta === 0 ? "输入修改后的总张数，填 0 可清空。"
    : count === 0 ? "将清空全部 " + target.remaining + " 张重置卡。"
    : "修改后剩余 " + count + " 张，将" + (delta > 0 ? "增加 " : "收回 ") + Math.abs(delta) + " 张。";
}
function openGrant(names,batch) {
  if (!names.length || granting || grantDialog.open) return;
  if (names.length > batchLimit) return alert("一次最多发放给 " + batchLimit + " 人，请分批选择。");
  const targets = names.map(name => {
    const user = accounts.get(name);
    return user && {username:name, generation:user.generation, issued:user.cardsIssued, remaining:user.resetCards};
  });
  if (targets.some(t => !t || !Number.isSafeInteger(t.issued) || !Number.isSafeInteger(t.remaining)
      || t.remaining < 0 || t.remaining > t.issued || (batch && t.generation !== userSelection.selected.get(t.username)?.generation))) {
    alert("账号信息已变更，请刷新后重新选择。");
    return;
  }
  // Keep the displayed snapshot even if the list refreshes while editing.
  grantTargets = targets;
  grantBatch = batch;
  grantDialog.removeAttribute("data-reducing");
  document.getElementById("grantTitle").textContent = batch ? "发放额度重置卡" : "重置卡数量";
  document.getElementById("grantNames").textContent = batch
    ? "收卡人（" + names.length + "）  " + names.join("、")
    : names[0] + " · 当前剩余 " + targets[0].remaining + " 张";
  document.getElementById("grantLabel").textContent = batch ? "每人张数" : "调整为（张）";
  grantNumber.min = batch ? "1" : "0";
  grantNumber.value = batch ? "1" : String(targets[0].remaining);
  grantNumber.disabled = grantConfirm.hidden = false;
  grantConfirm.textContent = batch ? "确认发放" : "保存修改";
  grantCancel.textContent = "取消";
  grantPreview();
  grantDialog.showModal();
  if (!batch) grantNumber.select();
}
grantNumber.oninput = grantPreview;
grantCancel.onclick = function () { grantDialog.close(); };
grantDialog.oncancel = function (e) { if (granting) e.preventDefault(); };
document.getElementById("bGrantU").onclick = function () { openGrant([...userSelection.selected.keys()],true); };
document.getElementById("grantForm").onsubmit = async function (event) {
  event.preventDefault();
  if (granting || grantConfirm.hidden || !grantDialog.open || !grantTargets.length) return;
  grantPreview();
  if (grantConfirm.disabled) return;
  var count = grantNumber.valueAsNumber;
  granting = grantCancel.disabled = grantConfirm.disabled = grantNumber.disabled = true;
  var payload = grantBatch ? {count:count,targets:grantTargets}
    : {action:"set",quantity:count,targets:grantTargets};
  grantResult.textContent = grantBatch ? "正在发放…" : "正在保存…";
  try {
    var result = await api("/api/admin/reset-cards", "POST", payload, window.AbortSignal?.timeout?.(15000));
    if (result.ok) {
      grantResult.textContent = grantBatch
        ? "已向 " + result.users + " 人发放，共 " + result.granted + " 张重置卡。"
        : "已将 " + grantTargets[0].username + " 的重置卡数量设为 " + result.resetCards + " 张。";
      if (grantBatch) userSelection.clear();
      else document.getElementById("grantNames").textContent = grantTargets[0].username + " · 修改前剩余 " + grantTargets[0].remaining + " 张";
    } else {
      grantResult.textContent = result.error || "操作结果未确认，请刷新核对。";
    }
  } catch {
    grantResult.textContent = "操作结果未确认，请刷新核对。";
  }
  grantDialog.removeAttribute("data-reducing");
  granting = grantCancel.disabled = false;
  grantConfirm.hidden = true;
  grantCancel.textContent = "完成";
  grantCancel.focus();
  if ((await refreshUsers({quiet:true})) === false && grantDialog.open && grantConfirm.hidden)
    grantResult.textContent += " 列表未刷新，请手动刷新。";
};
document.getElementById("bDelF").onclick = async function () {
  const ids = [...feedbackSelection.selected.keys()];
  if (feedbackBusy || !ids.length) return;
  if (!confirm("删除 " + ids.length + " 条反馈（含附件）？不可恢复！")) return;
  setFeedbackBusy(true);
  feedbackMessage("正在删除反馈…");
  try {
    const data = await api("/api/admin/feedbacks", "DELETE", {ids});
    if (!Array.isArray(data.results)) {
      feedbackMessage(data.error || "删除结果未确认，请重新加载后核对。", true);
      return;
    }
    const done = new Set();
    for (const row of data.results) {
      if (row.status === "deleted" || row.status === "missing") {
        done.add(row.id);
        feedbackErrors.delete(row.id);
        feedbackSelection.selected.delete(row.id);
      } else {
        feedbackErrors.set(row.id, row.error);
      }
    }
    // 只移除已确认的条目。立即重新读取 KV 可能读到刚刚删除的旧版本。
    renderFeedbacks(feedbackItems.filter(item => !done.has(item.id)));
    const summary = ["已删除 " + data.deleted + " 条"];
    if (data.missing) summary.push("已不存在 " + data.missing + " 条");
    if (data.pending) summary.push("附件待清理 " + data.pending + " 条");
    if (data.failed) summary.push("失败 " + data.failed + " 条");
    const retry = feedbackSelection.selected.size > 0;
    const hint = retry ? "未完成项仍已选中，点击「删除所选」重试。" : "";
    feedbackMessage(summary.join("，") + "。" + hint, retry);
  } catch {
    feedbackMessage("删除结果未确认，已保留选择。请重新加载后核对。", true);
  } finally {
    setFeedbackBusy(false);
  }
};
document.getElementById("ki").addEventListener("keydown", function (e) {
  if (e.key === "Enter") doLogin();
});
async function saveFbFile(url, name) {
  try {
    var r = await fetch(url);
    if (!r.ok) throw 0;
    var b = await r.blob();
    var ou = URL.createObjectURL(b);
    var a = document.createElement("a");
    a.href = ou;
    a.download = name || "file";
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(ou);
      a.remove();
    }, 4000);
  } catch (e) {
    alert("保存失败，可长按附件手动保存");
  }
}
function showFbFiles(container, files) {
  // 附件名只作文本显示，下载沿用原文件名，无须拼接行内 JavaScript。
  if (!container.hidden) {
    container.querySelectorAll("video").forEach(video => video.pause());
    container.hidden = true;
    return;
  }
  container.hidden = false;
  if (container.childElementCount) return;
  for (const file of files) {
    const row = node("div", "");
    const url = "/api/admin/feedback-file?k=" + encodeURIComponent(file.key);
    const name = file.name || "附件";
    const type = String(file.type || "").split("/")[0];
    const preview = type === "image" || type === "video";
    if (preview) {
      const media = document.createElement(type === "image" ? "img" : "video");
      if (type === "image") media.alt = name;
      else media.controls = true;
      media.src = url;
      const save = node("button", type === "image" ? "保存图片" : "保存视频", "bv");
      save.onclick = () => saveFbFile(url, name);
      row.append(media, document.createElement("br"), save, " ");
    }
    const link = node("a", preview ? name : "附件 " + name, "blue");
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener";
    row.append(link);
    container.append(row);
  }
}
document.getElementById("fbSite").onchange = function () {
  feedbackSelection.clear();
  feedbackIncomplete = false;
  feedbackErrors.clear();
  renderFeedbacks([]);
  feedbackMessage("请加载所选站点的反馈。");
};
document.getElementById("fbBtn").onclick = async function () {
  if (feedbackBusy) return;
  setFeedbackBusy(true);
  feedbackMessage("正在加载反馈…");
  try {
    const site = document.getElementById("fbSite").value;
    const data = await api("/api/admin/feedbacks?site=" + encodeURIComponent(site));
    if (!data?.ok || !Array.isArray(data.feedbacks)) {
      const hint = feedbackItems.length ? "，下方保留上次加载的记录。" : "，请重试。";
      feedbackMessage((data?.error || "反馈列表读取失败") + hint, true);
      return;
    }
    feedbackSelection.clear();
    feedbackIncomplete = !!data.incomplete;
    feedbackErrors.clear();
    renderFeedbacks(data.feedbacks);
    feedbackMessage(data.feedbacks.length || feedbackIncomplete ? "" : "暂无反馈");
  } finally {
    setFeedbackBusy(false);
  }
};
function renderFeedbacks(items) {
  feedbackItems = items;
  document.getElementById("navBadgeFb").textContent = items.length ? String(items.length) : "";
  const fragment = document.createDocumentFragment();
  for (const entry of items) {
    const card = node("div", "", "card fcard");
    card.dataset.id = entry.id;
    const text = String(entry.text || "");
    const content = node("div", text, "fb-txt");
    card.append(content);
    if (text.length > 150 || text.split("\n").length > 3) {
      content.classList.add("clamp");
      const toggle = node("button", "展开全文", "fb-expand");
      toggle.setAttribute("aria-expanded", "false");
      toggle.onclick = () => {
        const collapsed = content.classList.toggle("clamp");
        toggle.textContent = collapsed ? "展开全文" : "收起";
        toggle.setAttribute("aria-expanded", String(!collapsed));
      };
      card.append(toggle);
    }
    const footer = node("div", "", "fb-foot");
    const meta = [fmtT(entry.t), entry.ip || "--", entry.contact].filter(Boolean).join(" · ");
    const actions = node("div", "", "fb-acts");
    const copy = node("button", "复制文本", "bv");
    copy.onclick = async () => alert(await copyAdminMessage(text) ? "已复制" : "复制失败");
    actions.append(copy);
    footer.append(node("span", meta, "fb-meta"), actions);
    card.append(footer);
    if (feedbackErrors.has(entry.id)) card.append(node("div", feedbackErrors.get(entry.id), "feedback-warning"));
    if (Array.isArray(entry.files) && entry.files.length) {
      const container = node("div", "", "fb-files");
      container.hidden = true;
      const show = node("button", "查看附件 (" + entry.files.length + ")", "bv");
      show.onclick = () => {
        showFbFiles(container, entry.files);
        show.setAttribute("aria-expanded", String(!container.hidden));
      };
      show.setAttribute("aria-expanded", "false");
      actions.append(show);
      card.append(container);
    }
    fragment.append(card);
  }
  document.getElementById("fl").replaceChildren(fragment);
  feedbackSelection.bind();
}
// 已登录（Cookie 有效）直接进入；旧书签 ?key= 由服务器换成 Cookie 后跳转回来，地址栏里不会留下密码
(function () {
  var M = { wrong: "密码错误", locked: "密码错误次数过多，请 15 分钟后再试", nokey: "本站未配置管理密码", cross: "请直接打开本站后台再登录" };
  var e = /[?&]err=([a-z]+)/.exec(location.search);
  if (e) {
    lm(M[e[1]] || "登录失败");
    try { history.replaceState(null, "", location.pathname); } catch (_e) {}
  }
  const request = ++usersRequest;
  api("/api/admin/users").then(data => {
    if (request === usersRequest && data.ok && Array.isArray(data.users)) enterAdmin(data);
  });
})();

// Fetch just the visible list. Only open the question and answer on demand.
function initReplyVotes() {
  const get = id => document.getElementById(id);
  const list = get("voteList"), status = get("voteStatus"), more = get("voteMore");
  const form = get("voteFilters"), refresh = get("voteRefresh");
  let sequence = 0, next = null, filters;
  function renderVote(item) {
    const card = document.createElement("details");
    const summary = document.createElement("summary");
    const meta = node("span", "", "vote-meta");
    const up = item.vote === 1;
    const model = modelLabel(item.model);
    meta.append(node("b", up ? "点赞" : "点踩", up ? "vote-up" : "vote-down"),
      node("strong", item.username), node("time", fmtT(item.rated_at)),
      node("span", model));
    summary.append(meta, node("span", item.preview || item.title, "vote-preview"));
    const body = node("div", "", "vote-body");
    card.append(summary, body);
    let loaded = false;
    card.ontoggle = async () => {
      if (!card.open || loaded) return;
      loaded = true;
      body.textContent = "正在读取问答…";
      const data = await api("/api/admin/reply-votes?id=" + item.id);
      if (!data.ok || !data.item) {
        body.textContent = data.error || "读取失败，请收起后重试";
        loaded = false;
        return;
      }
      const detail = data.item;
      const title = detail.title === item.preview ? "" : detail.title + " · ";
      body.replaceChildren(node("div", title + "对话 " + detail.conv_id, "sm"),
        renderAdminMessage({role:"user",content:detail.question || "（未保存提问）"}, "q-" + item.id),
        renderAdminMessage({role:"assistant",content:detail.answer,t:detail.reply_at}, "a-" + item.id));
    };
    return card;
  }
  async function load(append) {
    const current = ++sequence;
    if (!append) {
      filters = new URLSearchParams({vote:get("voteType").value,user:get("voteUser").value.trim()});
      list.replaceChildren();
      next = null;
    }
    const query = new URLSearchParams(filters);
    if (next) query.set("before", next);
    more.hidden = true;
    status.textContent = "正在加载评价…";
    const data = await api("/api/admin/reply-votes?" + query);
    if (current !== sequence) return;
    if (!data.ok || !Array.isArray(data.items)) {
      status.textContent = data.error || "加载失败，请刷新重试";
    } else {
      list.append(...data.items.map(renderVote));
      next = data.next;
      status.textContent = list.childElementCount
        ? "已显示 " + list.childElementCount + " 条 · 最新评价在前 · 展开查看问答"
        : "暂无符合条件的评价";
    }
    more.hidden = !next;
  }
  form.onsubmit = event => { event.preventDefault(); load(false); };
  form.onreset = () => setTimeout(() => load(false), 0);
  get("voteType").onchange = refresh.onclick = () => load(false);
  more.onclick = () => load(true);
  load(false);
}
