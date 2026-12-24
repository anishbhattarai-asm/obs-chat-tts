# Runs chat-tts.lua's own helper functions in OBS's LuaJIT (lua51.dll from an
# installed OBS), outside OBS: FFI set-up and structure sizes, UTF-16 file
# access in -TestDir (give it a path with non-English letters), environment
# variables, JSON fields and the folder warnings. It never starts a process.
# Prints one PASS or FAIL line per check. Used by test/lua.test.js.
param([string]$Script, [string]$TestDir, [string]$Dll = "C:\Program Files\obs-studio\bin\64bit\lua51.dll")
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class LuaCheck {
  delegate IntPtr NewState();
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadLibraryW(string path);
  [DllImport("kernel32.dll")] static extern IntPtr GetProcAddress(IntPtr h, string name);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr F0();
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void F1(IntPtr L);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int FLoad(IntPtr L, byte[] b, UIntPtr n, string name);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int FCall(IntPtr L, int a, int r, int e);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void FGet(IntPtr L, int idx, string k);
  [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr FStr(IntPtr L, int idx, out UIntPtr n);
  static T Fn<T>(IntPtr lib, string name) { return Marshal.GetDelegateForFunctionPointer<T>(GetProcAddress(lib, name)); }
  static string Str(FStr tostr, IntPtr L, int idx) {
    UIntPtr n; IntPtr s = tostr(L, idx, out n);
    if (s == IntPtr.Zero) return "(nil)";
    byte[] b = new byte[(int)n]; Marshal.Copy(s, b, 0, b.Length); return Encoding.UTF8.GetString(b);
  }
  public static string Run(string dll, byte[] code) {
    IntPtr lib = LoadLibraryW(dll);
    if (lib == IntPtr.Zero) return "SKIP lua51.dll not found";
    var newstate = Fn<F0>(lib, "luaL_newstate"); var openlibs = Fn<F1>(lib, "luaL_openlibs"); var close = Fn<F1>(lib, "lua_close");
    var load = Fn<FLoad>(lib, "luaL_loadbuffer"); var pcall = Fn<FCall>(lib, "lua_pcall"); var getfield = Fn<FGet>(lib, "lua_getfield"); var tostr = Fn<FStr>(lib, "lua_tolstring");
    IntPtr L = newstate(); openlibs(L);
    try {
      if (load(L, code, (UIntPtr)code.Length, "=chat-tts.lua") != 0) return "FAIL the script compiles: " + Str(tostr, L, -1);
      if (pcall(L, 0, 0, 0) != 0) return "FAIL the script loads: " + Str(tostr, L, -1);
      getfield(L, -10002, "RESULT");
      return Str(tostr, L, -1);
    } finally { close(L); }
  }
}
"@
$stub = @"
obslua = { LOG_INFO = 300, LOG_WARNING = 200, script_log = function(level, msg) end }
TEST_DIR = [[$TestDir]]
"@
$tests = @'

local out = {}
local function t(name, ok) out[#out + 1] = (ok and "PASS " or "FAIL ") .. name end
t("FFI set up with the expected 64-bit structure sizes", setup_ffi())
t("FFI set up again in the same Lua state (a reload)", setup_ffi())
t("folder with non-English letters is found", is_dir(TEST_DIR))
t("atomic write there", write_file_atomic(TEST_DIR .. "\\obs.json", '{"obsPid":1}'))
t("read back", read_file(TEST_DIR .. "\\obs.json") == '{"obsPid":1}')
t("no temp file left behind", not is_file(TEST_DIR .. "\\obs.json.obs.tmp"))
t("missing file", not is_file(TEST_DIR .. "\\missing.json") and read_file(TEST_DIR .. "\\missing.json") == nil)
local big = string.rep("x", 200000)
t("larger file round trip", write_file_atomic(TEST_DIR .. "\\big.txt", big) and read_file(TEST_DIR .. "\\big.txt") == big)
t("APPDATA read as UTF-16", env_var("APPDATA") ~= nil)
t("missing environment variable", env_var("CHAT_TTS_NO_SUCH_VARIABLE") == nil)
t("JSON string with escapes", json_field('{"detail":"C:\\\\x \\"y\\"","pid":12}', "detail") == 'C:\\x "y"')
t("JSON number and missing field", json_field('{"port":8791}', "port") == "8791" and json_field('{"a":1}', "detail") == nil)
local warn = function(p) return location_warning(p) or "" end
t("warning: OneDrive", warn("C:\\Users\\a\\OneDrive\\Documents\\ChatTTS"):find("OneDrive folder") ~= nil)
t("warning: OneDrive for work", warn("C:\\Users\\a\\OneDrive - Contoso\\Desktop\\ChatTTS"):find("OneDrive folder") ~= nil)
t("warning: Downloads", warn("C:\\Users\\a\\Downloads\\ChatTTS"):find("Downloads") ~= nil)
t("warning: inside a ZIP", warn("C:\\Users\\a\\AppData\\Local\\Temp\\Temp1_obs-chat-tts.zip\\ChatTTS"):find("ZIP") ~= nil)
t("warning: temporary folder", warn("C:\\Users\\a\\AppData\\Local\\Temp\\ChatTTS"):find("temporary") ~= nil)
t("every warning names C:\\Users\\<your name>\\ChatTTS", warn("C:\\Users\\a\\OneDrive\\ChatTTS"):find("C:\\Users\\<your name>\\ChatTTS", 1, true) ~= nil)
t("no warning: C:\\Users\\<name>\\ChatTTS", location_warning("C:\\Users\\a\\ChatTTS") == nil)
t("no warning: a folder with OneDrive-like letters", location_warning("C:\\Users\\a\\NotOneDriveStuff\\ChatTTS") == nil)
RESULT = table.concat(out, "\n")
'@
$code = $stub + [System.IO.File]::ReadAllText($Script, [System.Text.Encoding]::UTF8) + $tests
[LuaCheck]::Run($Dll, [System.Text.Encoding]::UTF8.GetBytes($code))
