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
function api(p) {
  return fetch(p, { credentials: "same-origin" })
    .then(function (r) {
      return r.text();
    })
    .then(function (t) {
      try {
        return JSON.parse(t);
      } catch (e) {
        return { ok: false, error: "返回异常" };
      }
    })
    .catch(function (e) {
      return { ok: false, error: "网络错误" };
    });
}
async function doLogin() {
  lm("验证中…", "#9a9aa3");
  var pw = document.getElementById("ki").value.trim();
  if (!pw) {
    lm("请输入密码");
    return;
  }
  // 密码只在登录时以 JSON 发一次，换成 HttpOnly Cookie；之后所有请求都不再带密码
  var lr = await fetch("/api/admin/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: pw }),
    credentials: "same-origin",
  })
    .then(function (r) { return r.json(); })
    .catch(function () { return { ok: false, error: "网络错误" }; });
  pw = "";
  document.getElementById("ki").value = "";
  if (!lr.ok) {
    lm(lr.error || "密码错误");
    return;
  }
  var j = await api("/api/admin/users");
  if (!j.ok) {
    lm(j.error || "登录失败");
    return;
  }
  enterAdmin(j);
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
  document.getElementById("kb").style.display = "none";
  document.getElementById("mn").classList.remove("hd");
  document.getElementById("bgv").classList.add("on");
  document.getElementById("credit").classList.remove("hd");
  // 对账：超时的预记账转正、已删账号残留并账；有变动就刷新一次列表
  fetch("/api/admin/reconcile", { method: "POST" })
    .then(function (r) { return r.json(); })
    .then(function (x) {
      if (x && x.ok && (x.settled || x.merged))
        api("/api/admin/users").then(function (jj) { if (jj.ok) { DELC = jj.deleted || null; showUsers(jj.users,jj.cleanup); } });
    })
    .catch(function () {});
  DELC = j.deleted || null;
  showUsers(j.users, j.cleanup);
  adminReady = true;
  activatePane(selectedPane);
  if (typeof syncNavPill === "function") {
    syncNavPill(true);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(function () { syncNavPill(true); });
    }
  }
}
async function refreshUsers() {
  var j = await api("/api/admin/users");
  if (!j.ok) { alert(j.error || "用户列表未刷新，请稍后重试"); return; }
  DELC = j.deleted || null;
  showUsers(j.users, j.cleanup);
}
var grantAccounts = new Map();
var userGenerations = Object.create(null);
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
      '" data-g="' + esc(u.generation || "") +
      '" data-ip="' +
      esc(u.ip || "") +
      '" data-dev="' +
      esc(u.dev || "") +
      '"><div class="row"><div style="min-width:0"><div class="ucard-head"><span class="ucard-avatar" aria-hidden="true">' +
      esc(userAvatarChar(u.username)) +
      '</span><div class="ucard-ident"><div class="ucard-name-row"><b>' +
      esc(u.username) +
      '</b><span class="ucard-pill">' +
      (+u.convs || 0) +
      ' 个对话</span>' +
      (u.model ? '<span class="ucard-pill">' + esc(u.model) + "</span>" : "") +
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
      '" data-a="f" data-ip="' +
      esc(u.ip || "") +
      '" data-dev="' +
      esc(u.dev || "") +
      '">封禁</button><button class="bd" data-u="' +
      esc(u.username) +
      '" data-a="b" data-ip="' +
      esc(u.ip || "") +
      '" data-dev="' +
      esc(u.dev || "") +
      '">拉黑</button><button class="bd" data-u="' +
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
        var j = await postJ("/api/admin/delete-user", {user: x.username, generations: {[x.username]: x.generation}, cleanupOnly: true});
        if (!j.ok) alert(j.error || "清理结果未确认");
        await refreshUsers();
      } catch { alert("清理结果未确认，请刷新核对"); }
      finally { b.disabled = false; }
    };
  });
  bindSelU();
  var bs = document
    .getElementById("ul")
    .querySelectorAll("button[data-u]");
  for (var j = 0; j < bs.length; j++) {
    bs[j].onclick = function () {
      var u = this.getAttribute("data-u");
      var a = this.getAttribute("data-a");
      if (a === "card") openGrant([u], false);
      else if (a === "v") viewConvs(u);
      else if (a === "b")
        blockUser(
          u,
          this.getAttribute("data-ip"),
          this.getAttribute("data-dev"),
        );
      else if (a === "f")
        banUser(
          u,
          this.getAttribute("data-ip"),
          this.getAttribute("data-dev"),
        );
      else delUser(u, userGenerations[u]);
    };
  }
}
function showUsers(us, cleanup) {
  allUsersList = Array.isArray(us) ? us : [];
  allCleanupList = Array.isArray(cleanup) ? cleanup : [];
  userGenerations = Object.fromEntries(allUsersList.map(function (u) { return [u.username, u.generation]; }));
  // Clear stale selections when a username has been reused.
  for (var name of Object.keys(selU || {}))
    if (!userGenerations[name] || selU[name].generation !== userGenerations[name]) delete selU[name];
  grantAccounts.clear();
  for (var i = 0; i < allUsersList.length; i++) {
    var u = allUsersList[i];
    grantAccounts.set(u.username, {username: u.username, generation: u.generation, issued: u.cardsIssued, remaining: u.resetCards});
  }
  var badge = document.getElementById("navBadgeUs");
  if (badge) badge.textContent = allUsersList.length ? String(allUsersList.length) : "";
  showSummary(allUsersList);
  renderUsersList();
}
async function viewConvs(u) {
  var j = await api(
    "/api/admin/user-convs?user=" + encodeURIComponent(u),
  );
  if (!j.ok) {
    alert("失败");
    return;
  }
  document.getElementById("ml").innerHTML = "";
  document.getElementById("mt").classList.add("hd");
  document.getElementById("cvBox").classList.remove("hd");
  var t = document.getElementById("ct");
  t.classList.remove("hd");
  t.textContent = u + " 的对话";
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
      c.id +
      '">查看内容</button></div></div>';
  }
  var cl = document.getElementById("cl");
  cl.innerHTML = h;
  var bs = cl.querySelectorAll("button[data-c]");
  for (var k = 0; k < bs.length; k++) {
    bs[k].onclick = function () {
      viewMsgs(this.getAttribute("data-u"), this.getAttribute("data-c"));
    };
  }
  document.getElementById("cvBox").scrollIntoView();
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
var messageViewRequest = 0;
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
async function delUser(u,generation) {
  if (!confirm("删除 " + u + " 及所有记录？不可恢复！")) return;
  await deleteSelected([u],{[u]:generation});
}
async function deleteSelected(names,generations) {
  try {
    var j = await postJ("/api/admin/delete-user", {users:names,generations:generations});
    if (!j.ok) alert(j.error || "删除结果未确认");
  } catch { alert("删除结果未确认，请核对清理状态"); }
  selU = {};
  await refreshUsers();
}
async function blockUser(u, ip, dev) {
  if (!ip && !dev) {
    alert("该用户无IP/设备记录");
    return;
  }
  var reason = prompt("拉黑 " + u + " 的理由（可空）:", "");
  if (reason === null) return;
  reason = reason.trim().slice(0, 100);
  if (ip) {
    await fetch("/api/admin/blacklist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "ip",
        value: ip,
        username: u,
        reason: reason,
      }),
    });
  }
  if (dev) {
    await fetch("/api/admin/blacklist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "device",
        value: dev,
        username: u,
        reason: reason,
      }),
    });
  }
  alert("已拉黑");
  loadBlacklist();
}
var navBanCount = 0, navBlCount = 0;
function syncBnBadge() {
  var badge = document.getElementById("navBadgeBn");
  if (!badge) return;
  var total = navBanCount + navBlCount;
  badge.textContent = total ? String(total) : "";
}
function pulseValue(el) {
  if (!el || !el.classList || typeof el.offsetWidth === "undefined") return;
  el.classList.remove("v-pop");
  void el.offsetWidth;
  el.classList.add("v-pop");
}
async function loadBlacklist() {
  var j = await api("/api/admin/blacklist");
  if (!j.ok) return;
  navBlCount = j.list.length;
  syncBnBadge();
  var h = "";
  if (!j.list.length) h = '<div class="card empty-state">黑名单为空</div>';
  for (var i = 0; i < j.list.length; i++) {
    var b = j.list[i];
    h +=
      '<div class="card bcard" data-t="' +
      esc(b.type) +
      '" data-v="' +
      esc(b.value) +
      '"><div class="row"><div style="min-width:0"><span class="entry-tag ' +
      (b.type === "ip" ? "ip" : "dev") +
      '">' +
      (b.type === "ip" ? "IP" : "设备") +
      "</span><b>" +
      esc(b.value) +
      '</b><div class="sm" style="margin-top:5px">' +
      esc(b.username || "--") +
      " · " +
      fmtT(b.t) +
      "</div>" +
      (b.reason
        ? '<span class="entry-reason">理由：' +
          esc(b.reason) +
          "</span>"
        : "") +
      '</div><button class="bv" data-t="' +
      esc(b.type) +
      '" data-v="' +
      esc(b.value) +
      '">解除</button></div></div>';
  }
  var el = document.getElementById("bl");
  el.innerHTML = h;
  bindSelB();
  var bs = el.querySelectorAll("button[data-v]");
  for (var k = 0; k < bs.length; k++) {
    bs[k].onclick = function () {
      unblock(this.getAttribute("data-t"), this.getAttribute("data-v"));
    };
  }
}
async function unblock(t, v) {
  if (!confirm("解除拉黑 " + v + "？")) return;
  var r = await fetch(
    "/api/admin/blacklist?" +
      "type=" +
      t +
      "&value=" +
      encodeURIComponent(v),
    { method: "DELETE" },
  );
  var j = await r.json();
  if (j.ok) loadBlacklist();
  else alert("失败");
}
document.getElementById("cvClose").onclick = function () {
  document.getElementById("cvBox").classList.add("hd");
  document.getElementById("cl").innerHTML = "";
  document.getElementById("ml").innerHTML = "";
};
document.getElementById("goBtn").onclick = doLogin;
document.getElementById("rfBtn").onclick = refreshUsers;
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
      for (var k = 0; k < ps.length; k++) ps[k].classList.toggle("on", ps[k].id === "p_" + id);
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
var PR_DEF = { flash_hit: 0.02, flash_miss: 1, flash_out: 4, pro_hit: 0.15, pro_miss: 4.5, pro_out: 13.5, peak_mult: 2, search: 5 };
function fillPricing(p) {
  for (var id in PR_IDS) { var k = PR_IDS[id]; document.getElementById(id).value = p[k] != null ? p[k] : PR_DEF[k]; }
  document.getElementById("pr_hd").value = Array.isArray(p.holidays) ? p.holidays.join(",") : "";
}
function fmtCost(c) {
  c = +c || 0;
  return "¥" + (c > 0 && c < 0.01 ? c.toFixed(4) : c.toFixed(2));
}
async function loadPricing() {
  var save = document.getElementById("prSave");
  save.disabled = true;
  var j = await api("/api/admin/pricing");
  if (!j.ok || !j.pricing) {
    loadedPanes.ov = false;
    document.getElementById("prMsg").textContent = "价格未载入，请重新打开概览重试";
    return;
  }
  fillPricing(j.pricing);
  document.getElementById("prMsg").textContent = "";
  save.disabled = false;
}
document.getElementById("prDef").onclick = function () {
  fillPricing(PR_DEF);
  var m = document.getElementById("prMsg");
  m.textContent = "已填入官方价，点保存生效";
  m.style.color = "#9a9aa3";
};
document.getElementById("prSave").onclick = async function () {
  var b = {};
  for (var id in PR_IDS) b[PR_IDS[id]] = document.getElementById(id).value;
  b.holidays = document.getElementById("pr_hd").value;
  var r = await fetch("/api/admin/pricing", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(b),
  });
  var j = await r.json();
  var m = document.getElementById("prMsg");
  if (j.ok) {
    m.textContent = "已保存，以后的对话按新价格记账" + (j.badHolidays && j.badHolidays.length ? "；以下日期不合法已忽略：" + j.badHolidays.join("、") : "");
    m.style.color = j.badHolidays && j.badHolidays.length ? "#f5b544" : "#2dd4bf";
    fillPricing(j.pricing);
    var jj = await api("/api/admin/users");
    if (jj.ok) { DELC = jj.deleted || null; showUsers(jj.users, jj.cleanup); }
  } else {
    m.textContent = j.error || "保存失败";
    m.style.color = "#fb7185";
  }
};
async function loadBalance() {
  var el = document.getElementById("balInfo");
  el.textContent = "查询中…";
  var j = await api("/api/admin/balance");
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
  if (!j.balances.length) {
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
async function loadSysp() {
  var field = document.getElementById("sysp"), save = document.getElementById("syspSave");
  var message = document.getElementById("syspMsg");
  field.disabled = save.disabled = true;
  message.textContent = "加载中…";
  var j = await api("/api/admin/sysprompt");
  if (!j.ok) {
    loadedPanes.sp = false;
    message.textContent = "提示词未载入，请重新打开此页重试";
    return;
  }
  field.value = j.prompt || "";
  syncSyspCount();
  message.textContent = j.prompt ? "当前已设置预设提示词" : "当前未设置";
  field.disabled = save.disabled = false;
}
document.getElementById("syspSave").onclick = async function () {
  var v = document.getElementById("sysp").value.trim().slice(0, 4000);
  var r = await fetch(
    "/api/admin/sysprompt",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: v }),
    },
  );
  var j = await r.json();
  var m = document.getElementById("syspMsg");
  if (j.ok) {
    m.textContent = v ? "已保存，即刻生效" : "已清空，预设提示词关闭";
    m.style.color = "#2dd4bf";
  } else {
    m.textContent = j.error || "保存失败";
    m.style.color = "#fb7185";
  }
};
document.getElementById("syspLoad").onclick = loadSysp;
document.getElementById("banBtn").onclick = loadBans;
var selBan = {};
function updSelBan() {
  var n = Object.keys(selBan).length;
  var e = document.getElementById("selBanCount");
  if (e) e.textContent = n ? "已选 " + n + " 条" : "";
}
function banDaysLabel(d) {
  return d === 1
    ? "一天"
    : d === 3
      ? "三天"
      : d === 5
        ? "五天"
        : d === 30
          ? "一个月"
          : d === 365
            ? "一年"
            : d + "天";
}
async function banUser(u, ip, dev) {
  var c = prompt(
    "封禁 " +
      u +
      "，请选择时长：\n1. 一天\n2. 三天\n3. 五天\n4. 一个月\n5. 一年",
    "1",
  );
  if (c === null) return;
  var days = { 1: 1, 2: 3, 3: 5, 4: 30, 5: 365 }[c.trim()];
  if (!days) {
    alert("请输入 1-5");
    return;
  }
  var reason = prompt("封禁理由（可空）:", "");
  if (reason === null) return;
  reason = reason.trim().slice(0, 100);
  var j = await postJ("/api/admin/ban", {
    username: u,
    days: days,
    reason: reason,
  });
  if (!j.ok) {
    alert(j.error || "失败");
    return;
  }
  var items = [];
  if (ip)
    items.push({ type: "ip", value: ip, username: u, reason: reason });
  if (dev)
    items.push({
      type: "device",
      value: dev,
      username: u,
      reason: reason,
    });
  if (items.length) await postJ("/api/admin/blacklist", { items: items });
  alert(
    "已封禁 " +
      banDaysLabel(days) +
      (items.length ? "，IP/设备已同步拉黑" : ""),
  );
  loadBans();
  loadBlacklist();
}
async function loadBans() {
  var j = await api("/api/admin/bans");
  if (!j.ok) return;
  navBanCount = j.list.length;
  syncBnBadge();
  var h = "";
  if (!j.list.length) h = '<div class="card empty-state">封禁名单为空</div>';
  for (var i = 0; i < j.list.length; i++) {
    var b = j.list[i];
    h +=
      '<div class="card bancard" data-u="' +
      esc(b.username) +
      '"><div class="row"><div style="min-width:0"><span class="entry-tag ban">封禁' +
      banDaysLabel(b.days) +
      "</span><b>" +
      esc(b.username) +
      '</b><div class="sm" style="margin-top:5px">解封：' +
      fmtT(b.until) +
      "</div>" +
      (b.reason
        ? '<span class="entry-reason">理由：' +
          esc(b.reason) +
          "</span>"
        : "") +
      '</div><button class="bv" data-u="' +
      esc(b.username) +
      '">解除</button></div></div>';
  }
  document.getElementById("banl").innerHTML = h;
  bindSelBan();
  var bs = document
    .getElementById("banl")
    .querySelectorAll("button[data-u]");
  for (var k = 0; k < bs.length; k++) {
    bs[k].onclick = function () {
      unbanUser(this.getAttribute("data-u"));
    };
  }
}
async function unbanUser(u) {
  if (!confirm("解除封禁 " + u + "？")) return;
  var r = await fetch("/api/admin/ban", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: u }),
  });
  var j = await r.json();
  if (j.ok) loadBans();
  else alert("失败");
}
function bindSelBan() {
  var cs = document.getElementById("banl").querySelectorAll(".bancard");
  for (var i = 0; i < cs.length; i++) {
    var c = cs[i];
    if (selBan[c.getAttribute("data-u")]) c.classList.add("sel");
    c.onclick = function (e) {
      if (e.target.closest("button")) return;
      var u = this.getAttribute("data-u");
      if (this.classList.contains("sel")) {
        this.classList.remove("sel");
        delete selBan[u];
      } else {
        this.classList.add("sel");
        selBan[u] = 1;
      }
      updSelBan();
    };
  }
  updSelBan();
}
document.getElementById("bSelBan").onclick = function () {
  var cs = document.getElementById("banl").querySelectorAll(".bancard");
  selBan = {};
  for (var i = 0; i < cs.length; i++) {
    cs[i].classList.add("sel");
    selBan[cs[i].getAttribute("data-u")] = 1;
  }
  updSelBan();
};
document.getElementById("bCanBan").onclick = function () {
  selBan = {};
  var cs = document.getElementById("banl").querySelectorAll(".bancard");
  for (var i = 0; i < cs.length; i++) cs[i].classList.remove("sel");
  updSelBan();
};
document.getElementById("bUnbBan").onclick = async function () {
  var us = Object.keys(selBan);
  if (!us.length) {
    alert("请先点选");
    return;
  }
  if (!confirm("解除 " + us.length + " 个封禁？")) return;
  var r = await fetch("/api/admin/ban", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ usernames: us }),
  });
  var j = await r.json();
  if (j.ok) {
    selBan = {};
    loadBans();
  } else alert("失败");
};
document.getElementById("bBanU").onclick = async function () {
  var us = Object.keys(selU);
  if (!us.length) {
    alert("请先点选用户卡片");
    return;
  }
  var c = prompt(
    "封禁 " +
      us.length +
      " 个用户，请选择时长：\n1. 一天\n2. 三天\n3. 五天\n4. 一个月\n5. 一年",
    "1",
  );
  if (c === null) return;
  var days = { 1: 1, 2: 3, 3: 5, 4: 30, 5: 365 }[c.trim()];
  if (!days) {
    alert("请输入 1-5");
    return;
  }
  var reason = prompt("封禁理由（可空）:", "");
  if (reason === null) return;
  reason = reason.trim().slice(0, 100);
  var bans = [];
  var items = [];
  for (var i = 0; i < us.length; i++) {
    bans.push({ username: us[i], days: days, reason: reason });
    var x = selU[us[i]];
    if (x.ip)
      items.push({
        type: "ip",
        value: x.ip,
        username: us[i],
        reason: reason,
      });
    if (x.dev)
      items.push({
        type: "device",
        value: x.dev,
        username: us[i],
        reason: reason,
      });
  }
  var j = await postJ("/api/admin/ban", { bans: bans });
  if (!j.ok) {
    alert(j.error || "失败");
    return;
  }
  if (items.length) await postJ("/api/admin/blacklist", { items: items });
  alert(
    "已封禁 " +
      us.length +
      " 个用户 " +
      banDaysLabel(days) +
      (items.length ? "，IP/设备已同步拉黑" : ""),
  );
  loadBans();
  loadBlacklist();
};
var selU = {},
  selF = {},
  selB = {};
function updSelU() {
  var n = Object.keys(selU).length;
  document.getElementById("bGrantU").disabled = !n;
  var e = document.getElementById("selUCount");
  if (e) e.textContent = n ? "已选 " + n + " 个" : "";
}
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
  updSelF();
}
function updSelF() {
  var n = Object.keys(selF).length;
  document.getElementById("bDelF").disabled = feedbackBusy || !n;
  var e = document.getElementById("selFCount");
  if (e) e.textContent = n ? "已选 " + n + " 条" : "";
}
function updSelB() {
  var n = Object.keys(selB).length;
  var e = document.getElementById("selBCount");
  if (e) e.textContent = n ? "已选 " + n + " 条" : "";
}
function toggleCard(c, map, key, get) {
  if (c.classList.contains("sel")) {
    c.classList.remove("sel");
    delete map[key];
  } else {
    c.classList.add("sel");
    map[key] = get();
  }
}
function bindSelU() {
  var cs = document.getElementById("ul").querySelectorAll(".ucard");
  for (var i = 0; i < cs.length; i++) {
    var c = cs[i];
    if (selU[c.getAttribute("data-u")]) c.classList.add("sel");
    c.onclick = function (e) {
      if (e.target.closest("button")) return;
      var u = this.getAttribute("data-u");
      toggleCard(
        this,
        selU,
        u,
        function () {
          return {
            generation: this.getAttribute("data-g"),
            ip: this.getAttribute("data-ip"),
            dev: this.getAttribute("data-dev"),
          };
        }.bind(this),
      );
      updSelU();
    };
  }
  updSelU();
}
function bindSelB() {
  var cs = document.getElementById("bl").querySelectorAll(".bcard");
  for (var i = 0; i < cs.length; i++) {
    var c = cs[i];
    var k = c.getAttribute("data-t") + ":" + c.getAttribute("data-v");
    if (selB[k]) c.classList.add("sel");
    c.onclick = function (e) {
      if (e.target.closest("button")) return;
      var kk =
        this.getAttribute("data-t") + ":" + this.getAttribute("data-v");
      toggleCard(
        this,
        selB,
        kk,
        function () {
          return {
            t: this.getAttribute("data-t"),
            v: this.getAttribute("data-v"),
          };
        }.bind(this),
      );
      updSelB();
    };
  }
  updSelB();
}
function bindSelF() {
  var cs = document.getElementById("fl").querySelectorAll(".fcard");
  for (var i = 0; i < cs.length; i++) {
    var c = cs[i];
    if (selF[c.getAttribute("data-id")]) c.classList.add("sel");
    c.onclick = function (e) {
      if (e.target.closest("button") || e.target.closest("a")) return;
      if (feedbackBusy) return;
      var fid = this.getAttribute("data-id");
      toggleCard(this, selF, fid, function () {
        return 1;
      });
      updSelF();
    };
  }
  updSelF();
}
function clearSel(cls, map, upd) {
  selU = cls === "u" ? {} : selU;
  selF = cls === "f" ? {} : selF;
  selB = cls === "b" ? {} : selB;
  var cs = document.querySelectorAll(
    cls === "u" ? ".ucard" : cls === "f" ? ".fcard" : ".bcard",
  );
  for (var i = 0; i < cs.length; i++) cs[i].classList.remove("sel");
  upd();
}
async function postJ(p, b, signal) {
  var r = await fetch(p + "", {
    signal: signal,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(b),
  });
  return r.json();
}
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
  var targets = names.map(n => grantAccounts.get(n));
  if (targets.some(t => !t || !Number.isSafeInteger(t.issued) || !Number.isSafeInteger(t.remaining)
      || t.remaining < 0 || t.remaining > t.issued || (batch && t.generation !== selU[t.username].generation))) {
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
document.getElementById("bGrantU").onclick = function () { openGrant(Object.keys(selU),true); };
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
    var result = await postJ("/api/admin/reset-cards",payload,AbortSignal.timeout?.(15000));
    if (result.ok) {
      grantResult.textContent = grantBatch
        ? "已向 " + result.users + " 人发放，共 " + result.granted + " 张重置卡。"
        : "已将 " + grantTargets[0].username + " 的重置卡数量设为 " + result.resetCards + " 张。";
      if (grantBatch) selU = {};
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
  var list = await api("/api/admin/users");
  if (list.ok) {
    DELC = list.deleted || null;
    showUsers(list.users,list.cleanup);
  } else if (grantDialog.open && grantConfirm.hidden) {
    grantResult.textContent += " 列表未刷新，请手动刷新。";
  }
};
document.getElementById("bSelU").onclick = function () {
  var cs = document.getElementById("ul").querySelectorAll(".ucard");
  selU = {};
  for (var i = 0; i < cs.length; i++) {
    cs[i].classList.add("sel");
    var u = cs[i].getAttribute("data-u");
    selU[u] = {
      generation: cs[i].getAttribute("data-g"),
      ip: cs[i].getAttribute("data-ip"),
      dev: cs[i].getAttribute("data-dev"),
    };
  }
  updSelU();
};
document.getElementById("bCanU").onclick = function () {
  clearSel("u", selU, updSelU);
};
document.getElementById("bDelU").onclick = async function () {
  var us = Object.keys(selU);
  if (!us.length) {
    alert("请先点选用户卡片");
    return;
  }
  if (!confirm("删除 " + us.length + " 个用户及所有记录？不可恢复！"))
    return;
  await deleteSelected(us,Object.fromEntries(us.map(u=>[u,selU[u].generation])));
};
document.getElementById("bBlkU").onclick = async function () {
  var us = Object.keys(selU),
    items = [];
  for (var i = 0; i < us.length; i++) {
    var x = selU[us[i]];
    if (x.ip) items.push({ type: "ip", value: x.ip, username: us[i] });
    if (x.dev)
      items.push({ type: "device", value: x.dev, username: us[i] });
  }
  if (!us.length) {
    alert("请先点选用户卡片");
    return;
  }
  var reason = prompt("拉黑 " + us.length + " 个用户的理由（可空）:", "");
  if (reason === null) return;
  reason = reason.trim().slice(0, 100);
  for (var ri = 0; ri < items.length; ri++) items[ri].reason = reason;
  if (!items.length) {
    alert("所选用户无IP/设备记录");
    return;
  }
  var j = await postJ("/api/admin/blacklist", { items: items });
  if (j.ok) {
    loadBlacklist();
    alert("已拉黑");
  } else alert(j.error || "失败");
};
document.getElementById("bDelBlkU").onclick = async function () {
  var us = Object.keys(selU),
    items = [];
  for (var i = 0; i < us.length; i++) {
    var x = selU[us[i]];
    if (x.ip) items.push({ type: "ip", value: x.ip, username: us[i] });
    if (x.dev)
      items.push({ type: "device", value: x.dev, username: us[i] });
  }
  if (!us.length) {
    alert("请先点选用户卡片");
    return;
  }
  var reason2 = prompt(
    "删除并拉黑 " + us.length + " 个用户的理由（可空）:",
    "",
  );
  if (reason2 === null) return;
  reason2 = reason2.trim().slice(0, 100);
  for (var rj = 0; rj < items.length; rj++) items[rj].reason = reason2;
  if (!confirm("删除并拉黑 " + us.length + " 个用户？不可恢复！")) return;
  var generations = Object.fromEntries(us.map(u=>[u,selU[u].generation]));
  if (items.length) await postJ("/api/admin/blacklist", { items: items });
  await deleteSelected(us,generations);
};
document.getElementById("bSelF").onclick = function () {
  var cs = document.getElementById("fl").querySelectorAll(".fcard");
  selF = {};
  for (var i = 0; i < cs.length; i++) {
    cs[i].classList.add("sel");
    selF[cs[i].getAttribute("data-id")] = 1;
  }
  updSelF();
};
document.getElementById("bCanF").onclick = function () {
  clearSel("f", selF, updSelF);
};
document.getElementById("bDelF").onclick = async function () {
  const ids = Object.keys(selF);
  if (feedbackBusy || !ids.length) return;
  if (!confirm("删除 " + ids.length + " 条反馈（含附件）？不可恢复！")) return;
  setFeedbackBusy(true);
  feedbackMessage("正在删除反馈…");
  try {
    const response = await fetch("/api/admin/feedbacks", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    const data = await response.json();
    if (!Array.isArray(data.results)) {
      feedbackMessage(data.error || "删除结果未确认，请重新加载后核对。", true);
      return;
    }
    const done = new Set();
    for (const row of data.results) {
      if (row.status === "deleted" || row.status === "missing") {
        done.add(row.id);
        feedbackErrors.delete(row.id);
        delete selF[row.id];
      } else {
        feedbackErrors.set(row.id, row.error);
      }
    }
    // 只移除已确认的条目。立即重新读取 KV 可能读到刚刚删除的旧版本。
    renderFeedbacks(window._fbs.filter(item => !done.has(item.id)));
    const summary = ["已删除 " + data.deleted + " 条"];
    if (data.missing) summary.push("已不存在 " + data.missing + " 条");
    if (data.pending) summary.push("附件待清理 " + data.pending + " 条");
    if (data.failed) summary.push("失败 " + data.failed + " 条");
    const retry = Object.keys(selF).length > 0;
    const hint = retry ? "未完成项仍已选中，点击「删除所选」重试。" : "";
    feedbackMessage(summary.join("，") + "。" + hint, retry);
  } catch {
    feedbackMessage("删除结果未确认，已保留选择。请重新加载后核对。", true);
  } finally {
    setFeedbackBusy(false);
  }
};
document.getElementById("bSelB").onclick = function () {
  var cs = document.getElementById("bl").querySelectorAll(".bcard");
  selB = {};
  for (var i = 0; i < cs.length; i++) {
    cs[i].classList.add("sel");
    selB[
      cs[i].getAttribute("data-t") + ":" + cs[i].getAttribute("data-v")
    ] = {
      t: cs[i].getAttribute("data-t"),
      v: cs[i].getAttribute("data-v"),
    };
  }
  updSelB();
};
document.getElementById("bCanB").onclick = function () {
  clearSel("b", selB, updSelB);
};
document.getElementById("bUnbB").onclick = async function () {
  var ks = Object.keys(selB);
  if (!ks.length) {
    alert("请先点选");
    return;
  }
  if (!confirm("解除 " + ks.length + " 条拉黑？")) return;
  var items = [];
  for (var i = 0; i < ks.length; i++) items.push(selB[ks[i]]);
  var r = await fetch(
    "/api/admin/blacklist",
    {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: items }),
    },
  );
  var j = await r.json();
  if (j.ok) {
    selB = {};
    loadBlacklist();
  } else alert(j.error || "失败");
};
document.getElementById("ki").addEventListener("keydown", function (e) {
  if (e.key === "Enter") doLogin();
});
function copyFbText(i) {
  var fbs = window._fbs || [];
  var f = fbs[i];
  if (!f) return;
  var txt = f.text || "";
  function ok() {
    alert("已复制");
  }
  function fb() {
    var ta = document.createElement("textarea");
    ta.value = txt;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      ok();
    } catch (e) {
      alert("复制失败");
    }
    ta.remove();
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt).then(ok, fb);
  } else {
    fb();
  }
}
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
function showFbFiles(i) {
  var fbs = window._fbs || [];
  var f = fbs[i];
  if (!f || !f.files || !f.files.length) return;
  var el = document.getElementById("fbf" + i);
  if (el.style.display !== "none") {
    el.style.display = "none";
    return;
  }
  var h = "";
  for (var k = 0; k < f.files.length; k++) {
    var fl = f.files[k];
    var url =
      "/api/admin/feedback-file?" +
      "k=" +
      encodeURIComponent(fl.key);
    var nm = esc(fl.name || "附件");
    var nmJs = esc(String(fl.name || "附件").replace(/[\\'"<>&\r\n`]/g, ""));
    if ((fl.type || "").indexOf("image/") === 0) {
      h +=
        '<div style="margin-bottom:8px"><img src="' +
        url +
        '" style="max-width:100%;border-radius:8px"><br><button class="bv" style="padding:4px 10px;font-size:12px" onclick="saveFbFile(\'' +
        url +
        "','" +
        nmJs +
        '\')">保存图片</button> <a href="' +
        url +
        '" target="_blank" class="blue">' +
        nm +
        "</a></div>";
    } else if ((fl.type || "").indexOf("video/") === 0) {
      h +=
        '<div style="margin-bottom:8px"><video src="' +
        url +
        '" controls style="max-width:100%;border-radius:8px"></video><br><button class="bv" style="padding:4px 10px;font-size:12px" onclick="saveFbFile(\'' +
        url +
        "','" +
        nmJs +
        '\')">保存视频</button> <span class="sm">' +
        nm +
        "</span></div>";
    } else {
      h +=
        '<div><a href="' +
        url +
        '" target="_blank" class="blue">附件: ' +
        nm +
        "</a></div>";
    }
  }
  el.innerHTML = h;
  el.style.display = "block";
}
document.getElementById("fbSite").onchange = function () {
  selF = {};
  feedbackIncomplete = false;
  feedbackErrors.clear();
  window._fbs = [];
  document.getElementById("fl").textContent = "";
  updSelF();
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
      const hint = window._fbs?.length ? "，下方保留上次加载的记录。" : "，请重试。";
      feedbackMessage((data?.error || "反馈列表读取失败") + hint, true);
      return;
    }
    selF = {};
    feedbackIncomplete = !!data.incomplete;
    feedbackErrors.clear();
    renderFeedbacks(data.feedbacks);
    feedbackMessage(data.feedbacks.length || feedbackIncomplete ? "" : "暂无反馈");
  } finally {
    setFeedbackBusy(false);
  }
};
function renderFeedbacks(items) {
  window._fbs = items;
  var badge = document.getElementById("navBadgeFb");
  if (badge) badge.textContent = items.length ? String(items.length) : "";
  var h = "";
  for (var i = 0; i < items.length; i++) {
    var f = items[i];
    var txt = esc(f.text).replace(/\n/g, "<br>");
    var short = txt.length > 150;
    h +=
      '<div class="card fcard" data-id="' +
      esc(f.id) +
      '"><div class="fb-txt' +
      (short ? " clamp" : "") +
      '" id="fbt' +
      i +
      '">' +
      txt +
      "</div>" +
      (short
        ? '<a href="javascript:void(0)" class="fb-expand" onclick="var e=document.getElementById(\'fbt' +
          i +
          "');e.classList.toggle('clamp');this.textContent=e.classList.contains('clamp')?'展开全文':'收起'\">展开全文</a>"
        : "") +
      '<div class="fb-foot"><span class="fb-meta">' +
      fmtT(f.t) +
      " · " +
      esc(f.ip || "--") +
      (f.contact ? " · " + esc(f.contact) : "") +
      '</span><div class="fb-acts"><button class="bv" onclick="copyFbText(' +
      i +
      ')">复制文本</button>' +
      (f.files && f.files.length
        ? '<button class="bv" onclick="showFbFiles(' +
          i +
          ')">查看附件 (' +
          f.files.length +
          ")</button>"
        : "") +
      "</div></div>" +
      (feedbackErrors.has(f.id) ? '<div class="feedback-warning">' + esc(feedbackErrors.get(f.id)) + "</div>" : "") +
      '<div id="fbf' +
      i +
      '" style="display:none;margin-top:10px"></div></div>';
  }
  document.getElementById("fl").innerHTML = h;
  bindSelF();
}
// 已登录（Cookie 有效）直接进入；旧书签 ?key= 由服务器换成 Cookie 后跳转回来，地址栏里不会留下密码
(function () {
  var M = { wrong: "密码错误", locked: "密码错误次数过多，请 15 分钟后再试", nokey: "本站未配置管理密码", cross: "请直接打开本站后台再登录" };
  var e = /[?&]err=([a-z]+)/.exec(location.search);
  if (e) {
    lm(M[e[1]] || "登录失败");
    try { history.replaceState(null, "", location.pathname); } catch (_e) {}
  }
  api("/api/admin/users").then(function (j) { if (j && j.ok) enterAdmin(j); });
})();

// Fetch just the visible list. Only open the question and answer on demand.
function initReplyVotes() {
  const get = id => document.getElementById(id);
  const list = get("voteList"), status = get("voteStatus"), more = get("voteMore");
  const form = get("voteFilters"), refresh = get("voteRefresh");
  let sequence = 0, next = null, filters;
  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.textContent = text;
    return element;
  }
  function renderVote(item) {
    const card = document.createElement("details");
    const summary = document.createElement("summary");
    const meta = node("span", "", "vote-meta");
    const up = item.vote === 1;
    const model = item.model === "deepseek-v4-flash" ? "V4 Flash" :
      item.model === "deepseek-v4-pro" ? "V4 Pro" : item.model || "模型未知";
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
