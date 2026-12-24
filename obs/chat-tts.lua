-- Chat TTS for OBS (Windows). Add with Tools > Scripts > +.
--
-- What it does:
--   * Finds the app next to this script (app\ and node\ in the same folder),
--     so there are no paths to set. Spaces and non-English letters in the
--     path are fine.
--   * When OBS opens, starts the app hidden at below-normal priority, and
--     reuses it if it is already running.
--   * Ties the app it started to OBS: Windows ends it when OBS ends, even if
--     OBS crashes. An app you started by hand is never stopped.
--   * Restarts the app if it crashes, at most 3 times in 5 minutes.
--   * Refreshes the browser source once the app answers.
--   * Tells the app when streaming starts and stops (obs.json).
--   * Buttons: add (or update) the browser source in the current scene, only
--     when you press it; and open the control page. Both are also hotkeys,
--     with no key set until you choose one.
-- Reloading this script or switching scene collection leaves the app
-- running and never starts a second copy.
--
-- Safety: it uses OBS's built-in LuaJIT FFI for a few Windows calls only.
-- Every structure size is checked before first use, every result is
-- checked, and every handle is closed; on any problem it writes to the
-- script log and the status line, and does nothing. It never terminates a
-- process: to restart the app (after a port change) it asks the app to exit.

obs = obslua
local ffi = require("ffi")
local bit = require("bit")

local S = { node = "", app_dir = "", data_dir = "", extra = "", port = 8787, here = "", layout = "" }
local st = {
  ffi_ok = false, obs_pid = 0,
  proc = nil, pid = 0, owned = false, job = nil, app_port = 0,
  restarts = {}, gave_up = false, refreshed_pid = 0, restart_pending = false,
  obs_json_pending = nil, settings = nil, status = "starting", warning = nil,
  setup_opened = false, needs_setup = false, update = nil, hk_add = nil, hk_open = nil,
}

local CREATE_NO_WINDOW = 0x08000000
local BELOW_NORMAL_PRIORITY_CLASS = 0x00004000
local WAIT_OBJECT_0, WAIT_TIMEOUT = 0, 0x102
local SYNCHRONIZE, PROCESS_QUERY_LIMITED_INFORMATION = 0x00100000, 0x1000
local JOB_EXTENDED_LIMIT_INFO, JOB_KILL_ON_CLOSE = 9, 0x2000
local MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH = 0x1, 0x8
local GENERIC_READ, GENERIC_WRITE = 0x80000000, 0x40000000
local FILE_SHARE_ALL = 0x7
local OPEN_EXISTING, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL = 3, 2, 0x80
local INVALID_ATTRIBUTES, ATTRIBUTE_DIRECTORY = 0xFFFFFFFF, 0x10
local CP_UTF8 = 65001
local EXIT_PORT_IN_USE = 3
local SOURCE_BASE_NAME = "Chat TTS audio"

local function info(msg) obs.script_log(obs.LOG_INFO, "[chat-tts] " .. msg) end
local function warn(msg) obs.script_log(obs.LOG_WARNING, "[chat-tts] " .. msg) end

-- The status line in the script's settings: a warning about the folder, the
-- app's state, and notes about setup and updates.
local function set_status(msg)
  if msg then st.status = msg end
  local parts = {}
  if st.warning then parts[#parts + 1] = "Warning: " .. st.warning end
  parts[#parts + 1] = st.status
  if st.needs_setup then parts[#parts + 1] = "Setup is not finished: press \"Open control page\"." end
  if st.update then parts[#parts + 1] = "A new version (" .. st.update .. ") is available: see the control page. Close OBS before replacing the folder." end
  if st.settings ~= nil then obs.obs_data_set_string(st.settings, "status_info", table.concat(parts, "\n")) end
end

-- FFI setup. Sizes are the documented 64-bit Windows sizes. Each definition
-- is added on its own, so a reload in the same Lua state (where they exist
-- already) still gets any that are new.
local C = ffi.C
local shell32 = nil
local CDEFS = {
  "typedef uint32_t CTTS_DWORD;", "typedef int32_t CTTS_BOOL;", "typedef uint16_t CTTS_WCHAR;", "typedef void *CTTS_HANDLE;",
  [[typedef struct { CTTS_DWORD cb; CTTS_WCHAR *lpReserved; CTTS_WCHAR *lpDesktop; CTTS_WCHAR *lpTitle;
    CTTS_DWORD dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
    uint16_t wShowWindow; uint16_t cbReserved2; uint8_t *lpReserved2;
    CTTS_HANDLE hStdInput, hStdOutput, hStdError; } CTTS_STARTUPINFOW;]],
  "typedef struct { CTTS_HANDLE hProcess; CTTS_HANDLE hThread; CTTS_DWORD dwProcessId; CTTS_DWORD dwThreadId; } CTTS_PROCESS_INFORMATION;",
  [[typedef struct { int64_t PerProcessUserTimeLimit; int64_t PerJobUserTimeLimit; CTTS_DWORD LimitFlags;
    size_t MinimumWorkingSetSize; size_t MaximumWorkingSetSize; CTTS_DWORD ActiveProcessLimit;
    uintptr_t Affinity; CTTS_DWORD PriorityClass; CTTS_DWORD SchedulingClass; } CTTS_JOB_BASIC;]],
  "typedef struct { uint64_t r, w, o, rt, wt, ot; } CTTS_IO_COUNTERS;",
  [[typedef struct { CTTS_JOB_BASIC BasicLimitInformation; CTTS_IO_COUNTERS IoInfo; size_t ProcessMemoryLimit;
    size_t JobMemoryLimit; size_t PeakProcessMemoryUsed; size_t PeakJobMemoryUsed; } CTTS_JOB_EXTENDED;]],
  "typedef struct { CTTS_DWORD lo; CTTS_DWORD hi; } CTTS_FILETIME;",
  "CTTS_DWORD GetCurrentProcessId(void);",
  "CTTS_DWORD GetLastError(void);",
  "CTTS_BOOL CloseHandle(CTTS_HANDLE h);",
  "int MultiByteToWideChar(unsigned int cp, CTTS_DWORD flags, const char *s, int n, CTTS_WCHAR *w, int wn);",
  "int WideCharToMultiByte(unsigned int cp, CTTS_DWORD flags, const CTTS_WCHAR *w, int wn, char *s, int n, const char *d, CTTS_BOOL *u);",
  "CTTS_BOOL CreateProcessW(const CTTS_WCHAR *app, CTTS_WCHAR *cmd, void *pa, void *ta, CTTS_BOOL inherit, CTTS_DWORD flags, void *env, const CTTS_WCHAR *cwd, CTTS_STARTUPINFOW *si, CTTS_PROCESS_INFORMATION *pi);",
  "CTTS_DWORD WaitForSingleObject(CTTS_HANDLE h, CTTS_DWORD ms);",
  "CTTS_BOOL GetExitCodeProcess(CTTS_HANDLE h, CTTS_DWORD *code);",
  "CTTS_HANDLE OpenProcess(CTTS_DWORD access, CTTS_BOOL inherit, CTTS_DWORD pid);",
  "CTTS_BOOL QueryFullProcessImageNameW(CTTS_HANDLE h, CTTS_DWORD flags, CTTS_WCHAR *name, CTTS_DWORD *size);",
  "CTTS_BOOL GetProcessTimes(CTTS_HANDLE h, CTTS_FILETIME *c, CTTS_FILETIME *e, CTTS_FILETIME *k, CTTS_FILETIME *u);",
  "CTTS_HANDLE CreateJobObjectW(void *attrs, const CTTS_WCHAR *name);",
  "CTTS_BOOL SetInformationJobObject(CTTS_HANDLE job, int cls, void *info, CTTS_DWORD len);",
  "CTTS_BOOL AssignProcessToJobObject(CTTS_HANDLE job, CTTS_HANDLE proc);",
  "CTTS_BOOL MoveFileExW(const CTTS_WCHAR *from, const CTTS_WCHAR *to, CTTS_DWORD flags);",
  "CTTS_HANDLE CreateFileW(const CTTS_WCHAR *name, CTTS_DWORD access, CTTS_DWORD share, void *sa, CTTS_DWORD disposition, CTTS_DWORD flags, CTTS_HANDLE tmpl);",
  "CTTS_BOOL ReadFile(CTTS_HANDLE h, void *buf, CTTS_DWORD n, CTTS_DWORD *got, void *ov);",
  "CTTS_BOOL WriteFile(CTTS_HANDLE h, const char *buf, CTTS_DWORD n, CTTS_DWORD *done, void *ov);",
  "CTTS_BOOL DeleteFileW(const CTTS_WCHAR *name);",
  "CTTS_DWORD GetFileAttributesW(const CTTS_WCHAR *name);",
  "CTTS_BOOL CreateDirectoryW(const CTTS_WCHAR *name, void *sa);",
  "CTTS_DWORD GetEnvironmentVariableW(const CTTS_WCHAR *name, CTTS_WCHAR *buf, CTTS_DWORD size);",
  "void *ShellExecuteW(void *hwnd, const CTTS_WCHAR *op, const CTTS_WCHAR *file, const CTTS_WCHAR *params, const CTTS_WCHAR *dir, int show);",
}

local function setup_ffi()
  for _, def in ipairs(CDEFS) do
    local ok, err = pcall(ffi.cdef, def)
    if not ok and not tostring(err):find("redefine") then
      warn("FFI definition failed: " .. tostring(err))
      return false
    end
  end
  local sizes_ok = ffi.abi("64bit") and ffi.abi("win")
    and ffi.sizeof("CTTS_STARTUPINFOW") == 104
    and ffi.sizeof("CTTS_PROCESS_INFORMATION") == 24
    and ffi.sizeof("CTTS_JOB_EXTENDED") == 144
    and ffi.sizeof("CTTS_FILETIME") == 8
  if not sizes_ok then
    warn("unexpected platform or structure sizes; doing nothing")
    return false
  end
  local ok, lib = pcall(ffi.load, "shell32")
  if ok then shell32 = lib else warn("shell32 could not be loaded; \"Open control page\" will not work") end
  return true
end

local function wide(s)
  local n = C.MultiByteToWideChar(CP_UTF8, 0, s, -1, nil, 0)
  if n <= 0 then return nil end
  local buf = ffi.new("CTTS_WCHAR[?]", n)
  if C.MultiByteToWideChar(CP_UTF8, 0, s, -1, buf, n) <= 0 then return nil end
  return buf
end

local function narrow(w, len)
  local n = C.WideCharToMultiByte(CP_UTF8, 0, w, len, nil, 0, nil, nil)
  if n <= 0 then return nil end
  local buf = ffi.new("char[?]", n)
  if C.WideCharToMultiByte(CP_UTF8, 0, w, len, buf, n, nil, nil) <= 0 then return nil end
  return ffi.string(buf, n)
end

local function bad_handle(h)
  return h == nil or ffi.cast("intptr_t", h) == -1
end

-- File access with UTF-16 paths (Lua's io library cannot open paths with
-- non-English letters on Windows).
local function attributes(path)
  local w = wide(path)
  if not w then return nil end
  local a = tonumber(C.GetFileAttributesW(w))
  if a == INVALID_ATTRIBUTES then return nil end
  return a
end
local function is_file(path) local a = attributes(path) return a ~= nil and bit.band(a, ATTRIBUTE_DIRECTORY) == 0 end
local function is_dir(path) local a = attributes(path) return a ~= nil and bit.band(a, ATTRIBUTE_DIRECTORY) ~= 0 end

local function read_file(path)
  local w = wide(path)
  if not w then return nil end
  local h = C.CreateFileW(w, GENERIC_READ, FILE_SHARE_ALL, nil, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nil)
  if bad_handle(h) then return nil end
  local chunks, total = {}, 0
  local buf = ffi.new("uint8_t[65536]")
  local got = ffi.new("CTTS_DWORD[1]")
  while total < 1048576 do
    if C.ReadFile(h, buf, 65536, got, nil) == 0 then
      C.CloseHandle(h)
      return nil
    end
    local n = tonumber(got[0])
    if n == 0 then break end
    chunks[#chunks + 1] = ffi.string(buf, n)
    total = total + n
  end
  C.CloseHandle(h)
  return table.concat(chunks)
end

-- Written to a temp file and renamed over the old one, so the app never
-- reads half a file.
local function write_file_atomic(path, data)
  local tmp = path .. ".obs.tmp"
  local wt, wf = wide(tmp), wide(path)
  if not (wt and wf) then return false end
  local h = C.CreateFileW(wt, GENERIC_WRITE, 0, nil, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nil)
  if bad_handle(h) then return false end
  local done = ffi.new("CTTS_DWORD[1]")
  local ok = C.WriteFile(h, data, #data, done, nil) ~= 0 and tonumber(done[0]) == #data
  C.CloseHandle(h)
  if ok and C.MoveFileExW(wt, wf, bit.bor(MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH)) ~= 0 then return true end
  C.DeleteFileW(wt)
  return false
end

local function env_var(name)
  local wn = wide(name)
  if not wn then return nil end
  local buf = ffi.new("CTTS_WCHAR[1024]")
  local n = tonumber(C.GetEnvironmentVariableW(wn, buf, 1024))
  if n == 0 or n >= 1024 then return nil end
  return narrow(buf, n)
end

local function open_url(url)
  if shell32 == nil then return false end
  local wop, wurl = wide("open"), wide(url)
  if not (wop and wurl) then return false end
  local r = shell32.ShellExecuteW(nil, wop, wurl, nil, nil, 1)
  return tonumber(ffi.cast("intptr_t", r)) > 32
end

local function overlay_url() return string.format("http://127.0.0.1:%d/overlay", S.port) end
local function control_url(page) return string.format("http://127.0.0.1:%d/%s", S.port, page) end

-- Is this handle a node.exe that started at about this time (so not a
-- process ID that Windows has since given to another program)?
local function is_our_node(h, started_ms)
  local buf = ffi.new("CTTS_WCHAR[1024]")
  local size = ffi.new("CTTS_DWORD[1]", 1024)
  if C.QueryFullProcessImageNameW(h, 0, buf, size) == 0 then return false end
  local path = narrow(buf, size[0])
  if not path or not path:lower():match("\\node%.exe$") then return false end
  local c, e, k, u = ffi.new("CTTS_FILETIME"), ffi.new("CTTS_FILETIME"), ffi.new("CTTS_FILETIME"), ffi.new("CTTS_FILETIME")
  if C.GetProcessTimes(h, c, e, k, u) == 0 then return false end
  local created_ms = (tonumber(c.hi) * 4294967296 + tonumber(c.lo)) / 10000 - 11644473600000
  return math.abs(created_ms - started_ms) < 15000
end

local function close_proc()
  if st.proc ~= nil then C.CloseHandle(st.proc) end
  st.proc, st.pid, st.owned, st.app_port = nil, 0, false, 0
end

-- One field of a small JSON object: a string (escapes decoded) or a
-- number, true or false.
local function json_field(txt, name)
  local _, e = txt:find('"' .. name .. '"%s*:%s*"')
  if e then
    local out, i = {}, e + 1
    while i <= #txt do
      local c = txt:sub(i, i)
      if c == "\\" then
        local n = txt:sub(i + 1, i + 1)
        out[#out + 1] = ({ n = "\n", t = "\t", r = "\r" })[n] or n
        i = i + 2
      elseif c == '"' then
        return table.concat(out)
      else
        out[#out + 1] = c
        i = i + 1
      end
    end
    return nil
  end
  return txt:match('"' .. name .. '"%s*:%s*([%w%.%-]+)')
end

-- Uses an app that is already running on our port (started by hand, by an
-- earlier load of this script, or before a scene collection switch).
local function adopt_running()
  local txt = read_file(S.data_dir .. "\\app.pid")
  if not txt then return false end
  local pid = tonumber(json_field(txt, "pid"))
  local started = tonumber(json_field(txt, "startedAt"))
  local port = tonumber(json_field(txt, "port")) or 0
  local by = json_field(txt, "startedBy") or "?"
  if not pid or not started then return false end
  local h = C.OpenProcess(bit.bor(SYNCHRONIZE, PROCESS_QUERY_LIMITED_INFORMATION), 0, pid)
  if h == nil then return false end
  if C.WaitForSingleObject(h, 0) ~= WAIT_TIMEOUT or not is_our_node(h, started) then
    C.CloseHandle(h)
    return false
  end
  if st.proc ~= nil and st.pid ~= pid then close_proc() end
  st.proc, st.pid, st.owned, st.app_port = h, pid, false, port
  st.adopted_by = by
  info(string.format("using the running app (pid %d, started by %s, port %d)", pid, by, port))
  set_status(string.format("Running (pid %d, started by %s).", pid, by == "obs" and "OBS" or "hand"))
  return true
end

-- One job object per script load, kept open on purpose until OBS exits:
-- when the OBS process ends (normally or by a crash) Windows closes the
-- handle and ends the app with it. Closing it here would end the app, so
-- a reload leaves it open.
local function make_job()
  local job = C.CreateJobObjectW(nil, nil)
  if job == nil then
    warn("could not create a job object (error " .. C.GetLastError() .. "); the app's own OBS check will stop it")
    return nil
  end
  local limits = ffi.new("CTTS_JOB_EXTENDED")
  limits.BasicLimitInformation.LimitFlags = JOB_KILL_ON_CLOSE
  if C.SetInformationJobObject(job, JOB_EXTENDED_LIMIT_INFO, limits, ffi.sizeof(limits)) == 0 then
    warn("could not configure the job object (error " .. C.GetLastError() .. ")")
    C.CloseHandle(job)
    return nil
  end
  return job
end

-- A start that cannot work (files missing, port taken) is not retried
-- every 2 s; the status line says what to do.
local function start_failed(msg)
  st.gave_up = true
  set_status(msg)
  warn(msg)
  return false
end

-- What is missing from the app folder, or nil when it is complete.
local function missing_files()
  local need = {
    { S.node, "node\\node.exe" },
    { S.app_dir .. "\\src\\main.js", "app\\src\\main.js" },
    { S.app_dir .. "\\public\\overlay.html", "app\\public\\overlay.html" },
    { S.app_dir .. "\\blocklist.txt", "app\\blocklist.txt" },
    { S.app_dir .. "\\node_modules\\msedge-tts\\package.json", "app\\node_modules" },
  }
  local out = {}
  for _, n in ipairs(need) do if not is_file(n[1]) then out[#out + 1] = n[2] end end
  if #out == 0 then return nil end
  return table.concat(out, ", ")
end

local function start_app()
  local missing = missing_files()
  if missing then
    return start_failed("The app files next to this script are missing or incomplete (" .. missing .. "). Unzip the whole ChatTTS folder again, then reload this script.")
  end
  if not is_dir(S.data_dir) then
    local wd = wide(S.data_dir)
    if wd then C.CreateDirectoryW(wd, nil) end
  end
  local main = S.app_dir .. "\\src\\main.js"
  local cmd = string.format('"%s" "%s" --started-by=obs --obs-pid=%d --port=%d --data-dir="%s"', S.node, main, st.obs_pid, S.port, S.data_dir)
  if S.extra ~= "" then cmd = cmd .. " " .. S.extra end
  local wapp, wcmd, wcwd = wide(S.node), wide(cmd), wide(S.app_dir)
  if not (wapp and wcmd and wcwd) then return start_failed("Could not convert the paths.") end
  local si = ffi.new("CTTS_STARTUPINFOW")
  si.cb = ffi.sizeof(si)
  local pi = ffi.new("CTTS_PROCESS_INFORMATION")
  local flags = bit.bor(CREATE_NO_WINDOW, BELOW_NORMAL_PRIORITY_CLASS)
  if C.CreateProcessW(wapp, wcmd, nil, nil, 0, flags, nil, wcwd, si, pi) == 0 then
    return start_failed("Could not start the app (Windows error " .. C.GetLastError() .. ").")
  end
  C.CloseHandle(pi.hThread)
  if st.job == nil then st.job = make_job() end
  if st.job ~= nil and C.AssignProcessToJobObject(st.job, pi.hProcess) == 0 then
    warn("could not tie the app to OBS (error " .. C.GetLastError() .. "); the app's own OBS check will stop it")
  end
  if st.proc ~= nil then close_proc() end
  st.proc, st.pid, st.owned, st.app_port = pi.hProcess, tonumber(pi.dwProcessId), true, S.port
  st.refreshed_pid = 0
  info(string.format("started the app (pid %d, port %d)", st.pid, S.port))
  set_status(string.format("Starting (pid %d).", st.pid))
  return true
end

-- obs.json tells the app whether OBS is streaming, when OBS is closing, and
-- (stop_pid) when the app should exit so it can be started again.
local function write_obs_json(streaming, exiting, stop_pid)
  st.last_streaming = streaming
  local body = string.format('{"obsPid":%d,"streaming":%s,"exiting":%s,"stopPid":%d,"changedAt":%d}',
    st.obs_pid, streaming and "true" or "false", exiting and "true" or "false", stop_pid or 0, os.time() * 1000)
  if write_file_atomic(S.data_dir .. "\\obs.json", body) then
    st.obs_json_pending = nil
  else
    st.obs_json_pending = { streaming, exiting, stop_pid } -- the folder may not exist yet: retried
  end
end

local function refresh_source(src)
  local props = obs.obs_source_properties(src)
  if props == nil then return false end
  local p = obs.obs_properties_get(props, "refreshnocache")
  local ok = false
  if p ~= nil then
    obs.obs_property_button_clicked(p, src)
    ok = true
  end
  obs.obs_properties_destroy(props)
  return ok
end

-- Presses Refresh on every browser source showing our overlay URL.
local function refresh_overlays()
  local sources = obs.obs_enum_sources()
  if sources == nil then return 0 end
  local n = 0
  local prefix = overlay_url()
  for _, src in ipairs(sources) do
    if obs.obs_source_get_unversioned_id(src) == "browser_source" then
      local data = obs.obs_source_get_settings(src)
      local url = obs.obs_data_get_string(data, "url")
      obs.obs_data_release(data)
      if url:sub(1, #prefix) == prefix and refresh_source(src) then n = n + 1 end
    end
  end
  obs.source_list_release(sources)
  return n
end

-- The browser source this script made earlier (by UUID, else by name).
local function find_created()
  if st.settings == nil then return nil end
  local uuid = obs.obs_data_get_string(st.settings, "created_source_uuid")
  if uuid ~= "" and obs.obs_get_source_by_uuid ~= nil then
    local s = obs.obs_get_source_by_uuid(uuid)
    if s ~= nil then return s end
  end
  local name = obs.obs_data_get_string(st.settings, "created_source_name")
  if name ~= "" then
    local s = obs.obs_get_source_by_name(name)
    if s ~= nil then
      if obs.obs_source_get_unversioned_id(s) == "browser_source" then return s end
      obs.obs_source_release(s)
    end
  end
  return nil
end

local function unique_name(base)
  local name, i = base, 1
  while true do
    local s = obs.obs_get_source_by_name(name)
    if s == nil then return name end
    obs.obs_source_release(s)
    i = i + 1
    name = string.format("%s %d", base, i)
  end
end

local function source_settings()
  local d = obs.obs_data_create()
  obs.obs_data_set_bool(d, "is_local_file", false)
  obs.obs_data_set_string(d, "url", overlay_url())
  obs.obs_data_set_int(d, "width", 320)
  obs.obs_data_set_int(d, "height", 80)
  obs.obs_data_set_bool(d, "reroute_audio", true)  -- "Control audio via OBS"
  obs.obs_data_set_bool(d, "shutdown", false)      -- "Shutdown source when not visible"
  obs.obs_data_set_bool(d, "restart_when_active", false)
  return d
end

-- Button and hotkey: adds the browser source to the current scene, or, if
-- this script made one before, updates only that one (for example after a
-- port change) and adds it to the current scene if it is not there.
local function add_or_update_source()
  local ok, err = pcall(function()
    local scene_src = obs.obs_frontend_get_current_scene()
    if scene_src == nil then
      set_status("There is no current scene to add the browser source to.")
      return
    end
    local scene = obs.obs_scene_from_source(scene_src)
    local d = source_settings()
    local src = find_created()
    local msg
    if src ~= nil then
      obs.obs_source_update(src, d)
      local name = obs.obs_source_get_name(src)
      if scene ~= nil and obs.obs_scene_find_source(scene, name) == nil then
        obs.obs_scene_add(scene, src)
        msg = string.format("Updated \"%s\" (port %d) and added it to this scene.", name, S.port)
      else
        msg = string.format("Updated \"%s\" (port %d).", name, S.port)
      end
      refresh_source(src)
    else
      local name = unique_name(SOURCE_BASE_NAME)
      src = obs.obs_source_create("browser_source", name, d, nil)
      if src == nil then
        obs.obs_data_release(d)
        obs.obs_source_release(scene_src)
        set_status("OBS could not create a browser source (is the Browser plugin installed?).")
        return
      end
      if scene ~= nil then obs.obs_scene_add(scene, src) end
      if obs.obs_source_get_uuid ~= nil then obs.obs_data_set_string(st.settings, "created_source_uuid", obs.obs_source_get_uuid(src)) end
      obs.obs_data_set_string(st.settings, "created_source_name", name)
      msg = string.format("Added \"%s\" to this scene (Control audio via OBS on, port %d).", name, S.port)
    end
    obs.obs_data_release(d)
    obs.obs_source_release(src)
    obs.obs_source_release(scene_src)
    info(msg)
    set_status(msg)
  end)
  if not ok then
    warn("adding the browser source failed: " .. tostring(err))
    set_status("Adding the browser source failed; see the script log.")
  end
end

local function open_control_page()
  local url = control_url(st.needs_setup and "setup" or "control")
  if not open_url(url) then set_status("Could not open the browser. Open " .. url .. " yourself.") end
end

-- The app's last words in status.json, for the status line.
local function app_status()
  local s = read_file(S.data_dir .. "\\status.json")
  if not s then return nil end
  return {
    state = json_field(s, "state"), detail = json_field(s, "detail"), pid = tonumber(json_field(s, "pid")),
    needs_setup = s:find('"needsSetup"%s*:%s*true') ~= nil, update = s:match('"latest"%s*:%s*"([%w%.%-]+)"'),
  }
end

local function on_app_exit(code)
  if st.obs_exiting then return end -- the app stopped because OBS is closing
  if st.restart_pending then         -- we asked it to exit (port change)
    st.restart_pending = false
    start_app()
    return
  end
  if code == EXIT_PORT_IN_USE then
    local a = app_status() or {}
    st.gave_up = true
    if a.state == "another_copy" then
      set_status("Another copy of Chat TTS is already running (" .. (a.detail or "an older install") .. "). Close it first: remove its script from Tools > Scripts, or close the program that started it. Then reload this script.")
    else
      set_status(string.format("Port %d is used by another program. Enter another port above (for example %d); the browser source button then updates the source it made.", S.port, S.port + 1))
    end
    warn(st.status)
    return
  end
  if adopt_running() then return end -- a clean exit because another copy runs
  local now = os.time()
  local recent = {}
  for _, t in ipairs(st.restarts) do if now - t < 300 then recent[#recent + 1] = t end end
  st.restarts = recent
  if #recent >= 3 then
    st.gave_up = true
    set_status("Stopped restarting after 3 crashes in 5 minutes; see logs\\app.log in " .. S.data_dir .. ".")
    warn(st.status)
    return
  end
  st.restarts[#st.restarts + 1] = now
  warn(string.format("the app exited (code %d); restarting (%d of 3 in 5 minutes)", code, #st.restarts))
  start_app()
end

-- Every 2 s, never blocking: has the app exited, is it ready yet, and what
-- does it report?
local function tick()
  if not st.ffi_ok then return end
  local ok, err = pcall(function()
    if st.obs_json_pending then write_obs_json(st.obs_json_pending[1], st.obs_json_pending[2], st.obs_json_pending[3]) end
    if st.proc ~= nil then
      local r = C.WaitForSingleObject(st.proc, 0)
      if r == WAIT_OBJECT_0 then
        local code = ffi.new("CTTS_DWORD[1]")
        local exit_code = C.GetExitCodeProcess(st.proc, code) ~= 0 and tonumber(code[0]) or -1
        close_proc()
        on_app_exit(exit_code)
      elseif r ~= WAIT_TIMEOUT then
        warn("could not check the app process (error " .. C.GetLastError() .. ")")
        close_proc()
      end
    elseif not st.gave_up and not st.obs_exiting then
      if not adopt_running() then start_app() end
    end
    if st.pid ~= 0 then
      local a = app_status()
      if a and a.pid == st.pid then
        local changed = (a.needs_setup ~= st.needs_setup) or (a.update ~= st.update)
        st.needs_setup, st.update = a.needs_setup, a.update
        if a.state == "ready" and st.refreshed_pid ~= st.pid then
          st.refreshed_pid = st.pid
          local n = refresh_overlays()
          info(string.format("app ready; refreshed %d overlay source(s)", n))
          set_status(string.format("Running (pid %d, port %d).", st.pid, S.port))
          -- First run: open the setup page once.
          if st.needs_setup and not st.setup_opened and st.settings ~= nil and not obs.obs_data_get_bool(st.settings, "setup_page_opened") then
            st.setup_opened = true
            obs.obs_data_set_bool(st.settings, "setup_page_opened", true)
            if open_url(control_url("setup")) then info("opened the setup page") end
          end
        elseif changed then
          set_status()
        end
      end
    end
  end)
  if not ok then warn("tick failed: " .. tostring(err)) end
end

local function on_event(event)
  if not st.ffi_ok then return end
  if event == obs.OBS_FRONTEND_EVENT_STREAMING_STARTED then
    write_obs_json(true, false)
    info("streaming started")
  elseif event == obs.OBS_FRONTEND_EVENT_STREAMING_STOPPED then
    write_obs_json(false, false)
    info("streaming stopped")
  elseif event == obs.OBS_FRONTEND_EVENT_EXIT
      or (obs.OBS_FRONTEND_EVENT_SCRIPTING_SHUTDOWN ~= nil and event == obs.OBS_FRONTEND_EVENT_SCRIPTING_SHUTDOWN) then
    -- OBS is closing (scripting shuts down only on exit, not on a reload or
    -- a scene collection switch; EXIT itself comes after scripts unload).
    -- An app started by OBS then shuts down cleanly, and is not restarted.
    st.obs_exiting = true
    write_obs_json(false, true)
  end
end

local function trim_slash(p) return (p:gsub("/", "\\"):gsub("\\+$", "")) end

-- Warns (and still runs) when the folder is a poor home for Chat TTS: a ZIP
-- opened without unzipping, Downloads or a temporary folder (easy to clean
-- up), or a OneDrive folder (uploaded, and files can become online-only).
local MOVE_TO = "Move the ChatTTS folder to C:\\Users\\<your name>\\ChatTTS, then remove this script in Tools > Scripts and add it again from there."
local function location_warning(here)
  local l = here:lower() .. "\\"
  if l:find("%.zip\\") then return "this script is running from inside a ZIP file. Unzip the whole ChatTTS folder first. " .. MOVE_TO end
  if l:find("\\downloads\\") then return "Chat TTS is running from your Downloads folder, which is easy to clean up by mistake. " .. MOVE_TO end
  if l:find("\\onedrive[^\\]*\\") then return "Chat TTS is in a OneDrive folder: OneDrive uploads it and can turn its files into online-only placeholders, which can stop it from starting. " .. MOVE_TO end
  if l:find("\\temp\\") or l:find("\\tmp\\") then return "Chat TTS is running from a temporary folder. " .. MOVE_TO end
  return nil
end

-- Paths: the ChatTTS folder layout (chat-tts.lua next to app\ and node\),
-- else a source checkout (obs\chat-tts.lua inside the app folder, Node
-- installed). The advanced settings override either.
local function read_settings(settings)
  local here = trim_slash(script_path())
  S.here = here
  local auto_app, auto_node
  if is_file(here .. "\\app\\src\\main.js") or not is_file(here .. "\\..\\src\\main.js") then
    S.layout = "zip"
    auto_app, auto_node = here .. "\\app", here .. "\\node\\node.exe"
  else
    S.layout = "source"
    auto_app, auto_node = (here:gsub("\\[^\\]+$", "")), "C:\\Program Files\\nodejs\\node.exe"
  end
  local node = trim_slash(obs.obs_data_get_string(settings, "node_path"))
  local app = trim_slash(obs.obs_data_get_string(settings, "app_dir"))
  local data = trim_slash(obs.obs_data_get_string(settings, "data_dir"))
  S.node = node ~= "" and node or auto_node
  S.app_dir = app ~= "" and app or auto_app
  if data ~= "" then
    S.data_dir = data
  else
    local appdata = env_var("APPDATA")
    S.data_dir = appdata and (trim_slash(appdata) .. "\\ChatTTS") or (here .. "\\data")
  end
  S.extra = obs.obs_data_get_string(settings, "extra_args")
  S.port = obs.obs_data_get_int(settings, "port")
  if S.port < 1024 or S.port > 65535 then S.port = 8787 end
  st.warning = location_warning(here)
end

function script_description()
  return [[<b>Chat TTS</b> reads your YouTube live chat aloud through a browser source.<br>
1. Press <b>Add or update the browser source</b> (once).<br>
2. Press <b>Open control page</b> to finish setup.<br>
It starts with OBS and connects to your chat when you start streaming.]]
end

function script_properties()
  local p = obs.obs_properties_create()
  obs.obs_properties_add_text(p, "status_info", "Status", obs.OBS_TEXT_INFO)
  obs.obs_properties_add_button(p, "btn_add_source", "Add or update the browser source", function() add_or_update_source() return true end)
  obs.obs_properties_add_button(p, "btn_open", "Open control page", function() open_control_page() return true end)
  obs.obs_properties_add_int(p, "port", "Port (change only if 8787 is taken)", 1024, 65535, 1)
  obs.obs_properties_add_path(p, "node_path", "Advanced: node.exe (empty: automatic)", obs.OBS_PATH_FILE, "node.exe (node.exe)", nil)
  obs.obs_properties_add_path(p, "app_dir", "Advanced: app folder (empty: automatic)", obs.OBS_PATH_DIRECTORY, nil, nil)
  obs.obs_properties_add_path(p, "data_dir", "Advanced: user folder (empty: %APPDATA%\\ChatTTS)", obs.OBS_PATH_DIRECTORY, nil, nil)
  obs.obs_properties_add_text(p, "extra_args", "Advanced: extra app options", obs.OBS_TEXT_DEFAULT)
  return p
end

function script_defaults(settings)
  obs.obs_data_set_default_int(settings, "port", 8787)
  obs.obs_data_set_default_string(settings, "node_path", "")
  obs.obs_data_set_default_string(settings, "app_dir", "")
  obs.obs_data_set_default_string(settings, "data_dir", "")
  obs.obs_data_set_default_string(settings, "extra_args", "")
end

-- A new port restarts the app the script started (by asking it to exit);
-- other changed settings apply the next time the app starts.
function script_update(settings)
  if not st.ffi_ok then return end -- read_settings needs the FFI (set up in script_load)
  local old_port = S.port
  read_settings(settings)
  if S.port ~= old_port then
    if st.proc ~= nil and (st.owned or st.adopted_by == "obs") and st.app_port ~= S.port then
      info(string.format("port changed to %d; restarting the app", S.port))
      st.restart_pending = true
      write_obs_json(st.last_streaming == true, false, st.pid)
      set_status(string.format("Restarting on port %d...", S.port))
    elseif st.proc == nil then
      st.gave_up = false -- try again on the next tick with the new port
      set_status(string.format("Starting on port %d...", S.port))
    end
  end
end

function script_save(settings)
  for _, hk in ipairs({ { st.hk_add, "hotkey_add_source" }, { st.hk_open, "hotkey_open_control" } }) do
    if hk[1] ~= nil then
      local a = obs.obs_hotkey_save(hk[1])
      obs.obs_data_set_array(settings, hk[2], a)
      obs.obs_data_array_release(a)
    end
  end
end

function script_load(settings)
  st.settings = settings
  st.ffi_ok = setup_ffi()
  if not st.ffi_ok then
    obs.obs_data_set_string(settings, "status_info", "Disabled: see the script log.")
    return
  end
  read_settings(settings)
  st.obs_pid = tonumber(C.GetCurrentProcessId())
  st.hk_add = obs.obs_hotkey_register_frontend("chat_tts_add_source", "Chat TTS: add or update the browser source", function(pressed) if pressed then add_or_update_source() end end)
  st.hk_open = obs.obs_hotkey_register_frontend("chat_tts_open_control", "Chat TTS: open the control page", function(pressed) if pressed then open_control_page() end end)
  for _, hk in ipairs({ { st.hk_add, "hotkey_add_source" }, { st.hk_open, "hotkey_open_control" } }) do
    local a = obs.obs_data_get_array(settings, hk[2])
    obs.obs_hotkey_load(hk[1], a)
    obs.obs_data_array_release(a)
  end
  obs.obs_frontend_add_event_callback(on_event)
  set_status("Starting...")
  if st.warning then warn(st.warning) end
  write_obs_json(obs.obs_frontend_streaming_active(), false)
  if not adopt_running() then start_app() end
  obs.timer_add(tick, 2000)
end

-- A reload or a scene collection switch: the app keeps running. Only our
-- handle to the process is closed; the job handle stays open (see make_job).
function script_unload()
  obs.timer_remove(tick)
  if st.ffi_ok then
    obs.obs_frontend_remove_event_callback(on_event)
    for _, id in ipairs({ st.hk_add, st.hk_open }) do if id ~= nil then obs.obs_hotkey_unregister(id) end end
    close_proc()
  end
end
