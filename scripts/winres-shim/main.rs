//! Minimal `windres` replacement for the resource-only step used by `tauri-build`.
//!
//! Why this exists
//! ---------------
//! On this build machine the GNU toolchain can compile Rust with `rust-lld`, but
//! `windres.exe` cannot spawn `gcc -E` (CreateProcess fails for MinGW child
//! processes), so the Windows resource (icon + VERSIONINFO) embedded by
//! `tauri-build` / `embed-resource` fails to compile. This shim accepts the same
//! command line used by `embed-resource`:
//!
//!     windres --input <resource.rc> --output <libresource.a>
//!              --include-dir <dir> --output-format=coff --target pe-x86-64 -c 65001
//!
//! and directly emits an x86-64 COFF object containing a `.rsrc` section with:
//!   * RT_VERSION  (VS_VERSIONINFO built from the RC VERSIONINFO block)
//!   * RT_ICON / RT_GROUP_ICON (from `"<id> ICON "<ico path>"` statements)
//!   * RT_MANIFEST (from `<id> 24 "<file>"` or an inline string block)
//!
//! It intentionally supports only the subset of RC syntax that `tauri-winres`
//! generates. Build with the GNU rustc:
//!   rustc -O main.rs -o windres.exe

use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::PathBuf;

const RT_ICON: u32 = 3;
const RT_GROUP_ICON: u32 = 14;
const RT_VERSION: u32 = 16;
const RT_MANIFEST: u32 = 24;
const DEFAULT_LANG: u16 = 0x0409;

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut input: Option<String> = None;
    let mut output: Option<String> = None;
    let mut i = 1;
    while i < args.len() {
        let a = &args[i];
        if a == "--input" || a == "-i" {
            i += 1;
            input = args.get(i).cloned();
        } else if let Some(v) = a.strip_prefix("--input=") {
            input = Some(v.to_string());
        } else if a == "--output" || a == "-o" {
            i += 1;
            output = args.get(i).cloned();
        } else if let Some(v) = a.strip_prefix("--output=") {
            output = Some(v.to_string());
        }
        i += 1;
    }
    let input = match input {
        Some(v) => v,
        None => fail("missing --input"),
    };
    let output = match output {
        Some(v) => v,
        None => fail("missing --output"),
    };

    let rc = match fs::read_to_string(&input) {
        Ok(v) => v,
        Err(e) => fail(&format!("cannot read {}: {}", input, e)),
    };
    let base_dir = PathBuf::from(&input)
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));

    let resources = match parse_rc(&rc, &base_dir) {
        Ok(v) => v,
        Err(e) => fail(&e),
    };
    if resources.is_empty() {
        fail("no resources found in RC file");
    }
    let object = build_coff(&resources);
    if let Err(e) = fs::write(&output, &object) {
        fail(&format!("cannot write {}: {}", output, e));
    }
}

fn fail(msg: &str) -> ! {
    eprintln!("windres-shim: {}", msg);
    std::process::exit(1);
}

/* --------------------------------- 资源模型 --------------------------------- */

struct Resource {
    rtype: u32,
    name: u32,
    lang: u16,
    data: Vec<u8>,
}

struct VersionInfo {
    file_version: [u16; 4],
    product_version: [u16; 4],
    flags_mask: u32,
    flags: u32,
    file_os: u32,
    file_type: u32,
    file_subtype: u32,
    lang_table: String,
    strings: Vec<(String, String)>,
}

impl Default for VersionInfo {
    fn default() -> Self {
        VersionInfo {
            file_version: [0, 0, 0, 0],
            product_version: [0, 0, 0, 0],
            flags_mask: 0x3f,
            flags: 0,
            file_os: 0x40004,
            file_type: 1,
            file_subtype: 0,
            lang_table: "000004b0".to_string(),
            strings: Vec::new(),
        }
    }
}

struct IconDecl {
    name: u32,
    data: Vec<u8>,
}

/* --------------------------------- RC 解析 --------------------------------- */

fn parse_rc(rc: &str, base_dir: &PathBuf) -> Result<Vec<Resource>, String> {
    let lines: Vec<&str> = rc.lines().collect();
    let mut ver = VersionInfo::default();
    let mut has_version = false;
    let mut icons: Vec<IconDecl> = Vec::new();
    let mut manifests: Vec<(u32, Vec<u8>)> = Vec::new();

    let mut in_version = false;
    let mut saw_brace = false;
    let mut depth: i32 = 0;

    let mut idx = 0usize;
    while idx < lines.len() {
        let line = lines[idx].trim();
        idx += 1;
        if line.is_empty() || line.starts_with("#pragma") {
            continue;
        }

        if !in_version && (line.ends_with("VERSIONINFO") || line.contains(" VERSIONINFO")) {
            in_version = true;
            has_version = true;
            saw_brace = false;
            depth = 0;
            continue;
        }

        if in_version {
            let opens = line.matches('{').count() as i32;
            let closes = line.matches('}').count() as i32;
            if opens > 0 {
                saw_brace = true;
            }

            parse_version_line(line, &mut ver);

            depth += opens - closes;
            if saw_brace && depth <= 0 {
                in_version = false;
                saw_brace = false;
                depth = 0;
            }
            continue;
        }

        // 图标声明：`32512 ICON "C:\\path\\icon.ico"`（换行形式同样支持）
        if let Some(pos) = find_icon_keyword(line) {
            let name_part = line[..pos].trim();
            let rest = line[pos + "ICON".len()..].trim();
            let path_raw = extract_first_quoted(rest).ok_or_else(|| format!("invalid ICON statement: {}", line))?;
            let path = unescape_c(&path_raw);
            let icon_id = resolve_resource_id(name_part)?;
            let ico_path = resolve_path(&path, base_dir);
            let data = fs::read(&ico_path).map_err(|e| format!("cannot read icon {}: {}", ico_path.display(), e))?;
            icons.push(IconDecl { name: icon_id, data });
            continue;
        }

        // 清单声明：`1 24 "path"` 或 `1 24` 后跟 `{ "line" ... }`
        if let Some((res_id, rest)) = parse_manifest_header(line) {
            if let Some(path_raw) = extract_first_quoted(rest) {
                let path = unescape_c(&path_raw);
                let man_path = resolve_path(&path, base_dir);
                let data = fs::read(&man_path).map_err(|e| format!("cannot read manifest {}: {}", man_path.display(), e))?;
                manifests.push((res_id, data));
            } else {
                // 读取后续的 { "行" ... } 块
                let mut xml_lines: Vec<String> = Vec::new();
                let mut started = false;
                while idx < lines.len() {
                    let l = lines[idx].trim();
                    idx += 1;
                    if !started {
                        if l.is_empty() {
                            continue;
                        }
                        if l == "{" {
                            started = true;
                            continue;
                        }
                        break;
                    }
                    if l == "}" {
                        break;
                    }
                    if l.starts_with('"') && l.ends_with('"') && l.len() >= 2 {
                        let inner = &l[1..l.len() - 1];
                        // RC 字符串里的双引号写作 `""`（tauri-winres 生成的
                        // `xmlns=""urn:...""` 即此写法），必须还原成单个 `"`，
                        // 否则内嵌 manifest 不是合法 XML，Windows 会报“并行配置不正确”。
                        let unescaped: String = inner.replace("\"\"", "\"");
                        xml_lines.push(unescaped.trim().to_string());
                    }
                }
                manifests.push((res_id, xml_lines.join("\n").into_bytes()));
            }
            continue;
        }
    }

    let mut out: Vec<Resource> = Vec::new();

    if has_version {
        let data = build_version_resource(&ver);
        out.push(Resource {
            rtype: RT_VERSION,
            name: 1,
            lang: parse_lang_from_table(&ver.lang_table),
            data,
        });
    }

    // 图标：每张图像一个 RT_ICON（ID 从 1 递增），每个 ICON 声明生成一个 RT_GROUP_ICON
    let mut next_icon_id: u16 = 1;
    for decl in &icons {
        let group = build_group_icon(&decl.data, &mut next_icon_id, &mut out)?;
        out.push(Resource {
            rtype: RT_GROUP_ICON,
            name: decl.name,
            lang: DEFAULT_LANG,
            data: group,
        });
    }

    for (res_id, data) in manifests {
        out.push(Resource {
            rtype: RT_MANIFEST,
            name: res_id,
            lang: DEFAULT_LANG,
            data,
        });
    }

    Ok(out)
}

fn resolve_path(raw: &str, base_dir: &PathBuf) -> PathBuf {
    let p = PathBuf::from(raw);
    if p.is_absolute() {
        p
    } else {
        base_dir.join(p)
    }
}

fn parse_version_line(line: &str, ver: &mut VersionInfo) {
    if let Some(rest) = line.strip_prefix("FILEVERSION") {
        if let Some(v) = parse_four_numbers(rest) {
            ver.file_version = v;
        }
    } else if let Some(rest) = line.strip_prefix("PRODUCTVERSION") {
        if let Some(v) = parse_four_numbers(rest) {
            ver.product_version = v;
        }
    } else if let Some(rest) = line.strip_prefix("FILEFLAGSMASK") {
        if let Some(v) = parse_number(rest) {
            ver.flags_mask = v;
        }
    } else if let Some(rest) = line.strip_prefix("FILEFLAGS") {
        if let Some(v) = parse_number(rest) {
            ver.flags = v;
        }
    } else if let Some(rest) = line.strip_prefix("FILEOS") {
        if let Some(v) = parse_number(rest) {
            ver.file_os = v;
        }
    } else if let Some(rest) = line.strip_prefix("FILETYPE") {
        if let Some(v) = parse_number(rest) {
            ver.file_type = v;
        }
    } else if let Some(rest) = line.strip_prefix("FILESUBTYPE") {
        if let Some(v) = parse_number(rest) {
            ver.file_subtype = v;
        }
    } else if let Some(rest) = line.strip_prefix("BLOCK") {
        let inner = rest.trim().trim_matches('"');
        if inner.len() == 8 && inner.chars().all(|c| c.is_ascii_hexdigit()) {
            ver.lang_table = inner.to_string();
        }
    } else if line.starts_with("VALUE") {
        let rest = line["VALUE".len()..].trim_start();
        if let Some((key_raw, remain)) = parse_quoted(rest) {
            let remain = remain.trim_start();
            if let Some(remain) = remain.strip_prefix(',') {
                let remain = remain.trim_start();
                if let Some((val_raw, _)) = parse_quoted(remain) {
                    ver.strings.push((unescape_c(&key_raw), unescape_c(&val_raw)));
                }
            }
        }
    }
}

fn parse_number(raw: &str) -> Option<u32> {
    let t = raw.trim().trim_end_matches(',').trim();
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        u32::from_str_radix(hex.trim(), 16).ok()
    } else {
        t.parse::<u32>().ok()
    }
}

fn parse_four_numbers(raw: &str) -> Option<[u16; 4]> {
    let mut out = [0u16; 4];
    let parts: Vec<&str> = raw.split(',').collect();
    if parts.len() != 4 {
        return None;
    }
    for (i, p) in parts.iter().enumerate() {
        out[i] = p.trim().parse::<u16>().ok()?;
    }
    Some(out)
}

fn parse_lang_from_table(table: &str) -> u16 {
    if table.len() >= 4 {
        u16::from_str_radix(&table[..4], 16).unwrap_or(DEFAULT_LANG)
    } else {
        DEFAULT_LANG
    }
}

fn find_icon_keyword(line: &str) -> Option<usize> {
    let upper = line.to_ascii_uppercase();
    let bytes = upper.as_bytes();
    let needle = b"ICON";
    let mut start = 0;
    while let Some(pos) = upper[start..].find("ICON") {
        let abs = start + pos;
        let before_ok = abs > 0 && (bytes[abs - 1] == b' ' || bytes[abs - 1] == b'\t');
        let after = abs + needle.len();
        let after_ok = after < bytes.len() && (bytes[after] == b' ' || bytes[after] == b'\t');
        // 排除 "ICON" 作为更长单词一部分的情况
        if before_ok && after_ok {
            return Some(abs);
        }
        start = abs + needle.len();
        if start >= upper.len() {
            break;
        }
    }
    None
}

fn resolve_resource_id(raw: &str) -> Result<u32, String> {
    let t = raw.trim();
    if let Ok(n) = t.parse::<u32>() {
        if n <= 0xffff {
            return Ok(n);
        }
    }
    Err(format!("only numeric resource identifiers are supported for icons, got: {}", raw))
}

fn parse_manifest_header(line: &str) -> Option<(u32, &str)> {
    let mut parts = line.splitn(3, char::is_whitespace);
    let first = parts.next()?.trim();
    let second = parts.next()?.trim();
    if second != "24" {
        return None;
    }
    let res_id = first.parse::<u32>().ok()?;
    let rest = parts.next().unwrap_or("").trim();
    Some((res_id, rest))
}

/// 解析以双引号开头的字符串；RC 中以 `""` 表示字面双引号。返回 (内容, 剩余文本)。
fn parse_quoted(s: &str) -> Option<(String, &str)> {
    let mut chars = s.char_indices();
    match chars.next() {
        Some((_, '"')) => {}
        _ => return None,
    }
    let start = 1;
    let mut out = String::new();
    let bytes = s.as_bytes();
    let mut i = start;
    while i < s.len() {
        if bytes[i] == b'"' {
            if i + 1 < s.len() && bytes[i + 1] == b'"' {
                out.push('"');
                i += 2;
                continue;
            }
            return Some((out, &s[i + 1..]));
        }
        let ch = s[i..].chars().next()?;
        out.push(ch);
        i += ch.len_utf8();
    }
    None
}

fn extract_first_quoted(s: &str) -> Option<String> {
    let s = s.trim();
    if !s.starts_with('"') {
        return None;
    }
    parse_quoted(s).map(|(v, _)| v)
}

/// 还原 tauri-winres `escape_string` 产生的转义序列。
fn unescape_c(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.peek() {
            Some('\\') => {
                out.push('\\');
                chars.next();
            }
            Some('\'') => {
                out.push('\'');
                chars.next();
            }
            Some('n') => {
                out.push('\n');
                chars.next();
            }
            Some('r') => {
                out.push('\r');
                chars.next();
            }
            Some('t') => {
                out.push('\t');
                chars.next();
            }
            Some('"') => {
                out.push('"');
                chars.next();
            }
            _ => out.push('\\'),
        }
    }
    out
}

/* ------------------------------ 版本资源构建 ------------------------------ */

fn align4(v: &mut Vec<u8>) {
    while v.len() % 4 != 0 {
        v.push(0);
    }
}

fn push_utf16z(v: &mut Vec<u8>, text: &str) {
    for unit in text.encode_utf16() {
        v.extend_from_slice(&unit.to_le_bytes());
    }
    v.extend_from_slice(&0u16.to_le_bytes());
}

fn utf16_len_with_null(text: &str) -> u16 {
    (text.encode_utf16().count() + 1) as u16
}

/// 构建一个 VS_VERSIONINFO 风格的数据块。
fn vblock(key: &str, value: &[u8], value_len: u16, wtype: u16, children: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    body.extend_from_slice(&0u16.to_le_bytes()); // wLength 占位
    body.extend_from_slice(&value_len.to_le_bytes());
    body.extend_from_slice(&wtype.to_le_bytes());
    push_utf16z(&mut body, key);
    align4(&mut body);
    body.extend_from_slice(value);
    align4(&mut body);
    body.extend_from_slice(children);
    align4(&mut body);
    let len = body.len() as u16;
    body[0..2].copy_from_slice(&len.to_le_bytes());
    body
}

fn build_version_resource(ver: &VersionInfo) -> Vec<u8> {
    // VS_FIXEDFILEINFO (52 字节)
    let mut fixed = Vec::with_capacity(52);
    fixed.extend_from_slice(&0xFEEF04BDu32.to_le_bytes());
    fixed.extend_from_slice(&0x00010000u32.to_le_bytes());
    let fv_ms = ((ver.file_version[0] as u32) << 16) | ver.file_version[1] as u32;
    let fv_ls = ((ver.file_version[2] as u32) << 16) | ver.file_version[3] as u32;
    let pv_ms = ((ver.product_version[0] as u32) << 16) | ver.product_version[1] as u32;
    let pv_ls = ((ver.product_version[2] as u32) << 16) | ver.product_version[3] as u32;
    fixed.extend_from_slice(&fv_ms.to_le_bytes());
    fixed.extend_from_slice(&fv_ls.to_le_bytes());
    fixed.extend_from_slice(&pv_ms.to_le_bytes());
    fixed.extend_from_slice(&pv_ls.to_le_bytes());
    fixed.extend_from_slice(&ver.flags_mask.to_le_bytes());
    fixed.extend_from_slice(&ver.flags.to_le_bytes());
    fixed.extend_from_slice(&ver.file_os.to_le_bytes());
    fixed.extend_from_slice(&ver.file_type.to_le_bytes());
    fixed.extend_from_slice(&ver.file_subtype.to_le_bytes());
    fixed.extend_from_slice(&0u32.to_le_bytes()); // dwFileDateMS
    fixed.extend_from_slice(&0u32.to_le_bytes()); // dwFileDateLS
    debug_assert_eq!(fixed.len(), 52);

    // StringTable 子块
    let mut strings = Vec::new();
    for (k, v) in &ver.strings {
        if v.is_empty() {
            continue;
        }
        let mut value = Vec::new();
        push_utf16z(&mut value, v);
        let len_chars = utf16_len_with_null(v);
        let entry = vblock(k, &value, len_chars, 1, &[]);
        strings.extend_from_slice(&entry);
    }
    let string_table = vblock(&ver.lang_table, &[], 0, 1, &strings);
    let string_file_info = vblock("StringFileInfo", &[], 0, 1, &string_table);

    // VarFileInfo / Translation
    let lang = parse_lang_from_table(&ver.lang_table);
    let mut trans_value = Vec::with_capacity(4);
    trans_value.extend_from_slice(&lang.to_le_bytes());
    trans_value.extend_from_slice(&0x04b0u16.to_le_bytes());
    let translation = vblock("Translation", &trans_value, 4, 0, &[]);
    let var_file_info = vblock("VarFileInfo", &[], 0, 1, &translation);

    let mut children = Vec::new();
    children.extend_from_slice(&string_file_info);
    children.extend_from_slice(&var_file_info);

    vblock("VS_VERSION_INFO", &fixed, 52, 0, &children)
}

/* -------------------------------- 图标资源构建 -------------------------------- */

fn read_u16(b: &[u8], off: usize) -> Result<u16, String> {
    if off + 2 > b.len() {
        return Err("ICO truncated".to_string());
    }
    Ok(u16::from_le_bytes([b[off], b[off + 1]]))
}

fn read_u32(b: &[u8], off: usize) -> Result<u32, String> {
    if off + 4 > b.len() {
        return Err("ICO truncated".to_string());
    }
    Ok(u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]))
}

/// 解析 .ico，把每张图像写成 RT_ICON，并返回 RT_GROUP_ICON 数据。
fn build_group_icon(ico: &[u8], next_id: &mut u16, out: &mut Vec<Resource>) -> Result<Vec<u8>, String> {
    if ico.len() < 6 {
        return Err("ICO too small".to_string());
    }
    let reserved = read_u16(ico, 0)?;
    let kind = read_u16(ico, 2)?;
    let count = read_u16(ico, 4)?;
    if reserved != 0 || kind != 1 || count == 0 {
        return Err("invalid ICO header".to_string());
    }
    if 6 + (count as usize) * 16 > ico.len() {
        return Err("ICO directory truncated".to_string());
    }

    let mut group_entries: Vec<u8> = Vec::with_capacity((count as usize) * 14);
    for i in 0..count {
        let base = 6 + (i as usize) * 16;
        let width = ico[base];
        let height = ico[base + 1];
        let color_count = ico[base + 2];
        let planes = read_u16(ico, base + 4)?;
        let bit_count = read_u16(ico, base + 6)?;
        let bytes_in_res = read_u32(ico, base + 8)?;
        let image_offset = read_u32(ico, base + 12)? as usize;
        let end = image_offset
            .checked_add(bytes_in_res as usize)
            .ok_or_else(|| "ICO image range overflow".to_string())?;
        if end > ico.len() {
            return Err("ICO image data out of range".to_string());
        }
        let image = ico[image_offset..end].to_vec();
        let icon_id = *next_id;
        if icon_id == u16::MAX {
            return Err("too many icons".to_string());
        }
        *next_id = next_id.wrapping_add(1);
        out.push(Resource {
            rtype: RT_ICON,
            name: icon_id as u32,
            lang: DEFAULT_LANG,
            data: image,
        });

        group_entries.push(width);
        group_entries.push(height);
        group_entries.push(color_count);
        group_entries.push(0);
        group_entries.extend_from_slice(&planes.to_le_bytes());
        group_entries.extend_from_slice(&bit_count.to_le_bytes());
        group_entries.extend_from_slice(&bytes_in_res.to_le_bytes());
        group_entries.extend_from_slice(&icon_id.to_le_bytes());
    }

    let mut group = Vec::new();
    group.extend_from_slice(&0u16.to_le_bytes()); // reserved
    group.extend_from_slice(&1u16.to_le_bytes()); // type = icon
    group.extend_from_slice(&count.to_le_bytes());
    group.extend_from_slice(&group_entries);
    Ok(group)
}

/* -------------------------------- COFF 输出 -------------------------------- */

fn align_to(value: usize, align: usize) -> usize {
    (value + align - 1) & !(align - 1)
}

fn build_coff(resources: &[Resource]) -> Vec<u8> {
    // 按 (type, name, lang) 排序并组织成三级目录树
    let mut tree: BTreeMap<u32, BTreeMap<u32, BTreeMap<u16, &Resource>>> = BTreeMap::new();
    for res in resources {
        tree.entry(res.rtype)
            .or_default()
            .entry(res.name)
            .or_default()
            .insert(res.lang, res);
    }

    // 分配目录 / 数据项偏移（偏移相对于 .rsrc 节起点）
    let root_entries: usize = tree.len();
    let mut cursor: usize = 16 + root_entries * 8;

    let mut type_offsets: BTreeMap<u32, usize> = BTreeMap::new();
    for (rtype, names) in &tree {
        type_offsets.insert(*rtype, cursor);
        cursor += 16 + names.len() * 8;
    }

    let mut name_offsets: BTreeMap<(u32, u32), usize> = BTreeMap::new();
    for (rtype, names) in &tree {
        for (name, langs) in names {
            name_offsets.insert((*rtype, *name), cursor);
            cursor += 16 + langs.len() * 8;
        }
    }

    let mut data_entry_offsets: BTreeMap<(u32, u32, u16), usize> = BTreeMap::new();
    for (rtype, names) in &tree {
        for (name, langs) in names {
            for lang in langs.keys() {
                data_entry_offsets.insert((*rtype, *name, *lang), cursor);
                cursor += 16;
            }
        }
    }

    // 数据块偏移（8 字节对齐）
    let mut blob_offsets: BTreeMap<(u32, u32, u16), usize> = BTreeMap::new();
    for (rtype, names) in &tree {
        for (name, langs) in names {
            for (lang, res) in langs {
                cursor = align_to(cursor, 8);
                blob_offsets.insert((*rtype, *name, *lang), cursor);
                cursor += res.data.len();
            }
        }
    }
    let section_size = cursor;

    let mut sec = vec![0u8; section_size];

    // 写目录辅助
    fn write_dir(sec: &mut [u8], offset: usize, entries: &[(u32, usize, bool)]) {
        let mut p = offset;
        // Characteristics, TimeDateStamp, Major, Minor
        sec[p..p + 16].fill(0);
        let count = entries.len() as u16;
        sec[p + 12..p + 14].copy_from_slice(&0u16.to_le_bytes()); // named entries
        sec[p + 14..p + 16].copy_from_slice(&count.to_le_bytes());
        p += 16;
        for (id, target, is_dir) in entries {
            sec[p..p + 4].copy_from_slice(&id.to_le_bytes());
            let value = if *is_dir {
                0x8000_0000u32 | (*target as u32)
            } else {
                *target as u32
            };
            sec[p + 4..p + 8].copy_from_slice(&value.to_le_bytes());
            p += 8;
        }
    }

    // 根目录
    let root_list: Vec<(u32, usize, bool)> = tree.keys().map(|k| (*k, type_offsets[k], true)).collect();
    write_dir(&mut sec, 0, &root_list);

    // 类型目录
    for (rtype, names) in &tree {
        let list: Vec<(u32, usize, bool)> = names
            .keys()
            .map(|n| (*n, name_offsets[&(*rtype, *n)], true))
            .collect();
        write_dir(&mut sec, type_offsets[rtype], &list);
    }

    // 名称目录
    for (rtype, names) in &tree {
        for (name, langs) in names {
            let list: Vec<(u32, usize, bool)> = langs
                .keys()
                .map(|l| (*l as u32, data_entry_offsets[&(*rtype, *name, *l)], false))
                .collect();
            write_dir(&mut sec, name_offsets[&(*rtype, *name)], &list);
        }
    }

    // 数据项与数据块
    for (rtype, names) in &tree {
        for (name, langs) in names {
            for (lang, res) in langs {
                let de = data_entry_offsets[&(*rtype, *name, *lang)];
                let blob = blob_offsets[&(*rtype, *name, *lang)];
                sec[de..de + 4].copy_from_slice(&(blob as u32).to_le_bytes());
                sec[de + 4..de + 8].copy_from_slice(&(res.data.len() as u32).to_le_bytes());
                sec[de + 8..de + 12].copy_from_slice(&0u32.to_le_bytes()); // CodePage
                sec[de + 12..de + 16].copy_from_slice(&0u32.to_le_bytes()); // Reserved
                sec[blob..blob + res.data.len()].copy_from_slice(&res.data);
            }
        }
    }

    // ---- 重定位：资源数据项的 OffsetToData 是 RVA（相对镜像基址） ----
    // 在 COFF 目标文件里它暂存为节内偏移，必须给链接器一条
    // IMAGE_REL_AMD64_ADDR32NB 重定位，由链接器把 `.rsrc` 的 RVA 加进去。
    // 否则生成的 PE 中资源数据指针仍是小节内偏移（如 0x250），Windows 加载器
    // 会直接以“不是有效的 Win32 应用程序”（ERROR_BAD_EXE_FORMAT 193）拒绝启动。
    let mut reloc_vas: Vec<u32> = data_entry_offsets.values().map(|v| *v as u32).collect();
    reloc_vas.sort_unstable();
    let reloc_count = reloc_vas.len() as u16;

    // ---- 组装 COFF 目标文件 ----
    let mut out: Vec<u8> = Vec::with_capacity(60 + sec.len() + reloc_vas.len() * 10 + 34);

    // IMAGE_FILE_HEADER
    out.extend_from_slice(&0x8664u16.to_le_bytes()); // Machine = AMD64
    out.extend_from_slice(&1u16.to_le_bytes()); // NumberOfSections
    out.extend_from_slice(&0u32.to_le_bytes()); // TimeDateStamp
    let symbol_table_ptr_pos = out.len();
    out.extend_from_slice(&0u32.to_le_bytes()); // PointerToSymbolTable (回填)
    out.extend_from_slice(&0u32.to_le_bytes()); // NumberOfSymbols (回填)
    out.extend_from_slice(&0u16.to_le_bytes()); // SizeOfOptionalHeader
    out.extend_from_slice(&0u16.to_le_bytes()); // Characteristics

    // IMAGE_SECTION_HEADER
    let raw_ptr = 60u32;
    out.extend_from_slice(b".rsrc\0\0\0");
    out.extend_from_slice(&(sec.len() as u32).to_le_bytes()); // VirtualSize
    out.extend_from_slice(&0u32.to_le_bytes()); // VirtualAddress
    out.extend_from_slice(&(sec.len() as u32).to_le_bytes()); // SizeOfRawData
    out.extend_from_slice(&raw_ptr.to_le_bytes()); // PointerToRawData
    let reloc_ptr_pos = out.len();
    out.extend_from_slice(&0u32.to_le_bytes()); // PointerToRelocations (回填)
    out.extend_from_slice(&0u32.to_le_bytes()); // PointerToLinenumbers
    let reloc_count_pos = out.len();
    out.extend_from_slice(&0u16.to_le_bytes()); // NumberOfRelocations (回填)
    out.extend_from_slice(&0u16.to_le_bytes()); // NumberOfLinenumbers
    out.extend_from_slice(&0x4000_0040u32.to_le_bytes()); // INITIALIZED_DATA | MEM_READ

    debug_assert_eq!(out.len(), 60);
    out.extend_from_slice(&sec);

    // 重定位表（紧跟节数据，4 字节对齐）
    while out.len() % 4 != 0 {
        out.push(0);
    }
    let reloc_ptr = out.len() as u32;
    for va in &reloc_vas {
        out.extend_from_slice(&va.to_le_bytes()); // VirtualAddress（节内偏移）
        out.extend_from_slice(&0u32.to_le_bytes()); // SymbolTableIndex = 0（下方的 .rsrc 节符号）
        out.extend_from_slice(&0x0003u16.to_le_bytes()); // IMAGE_REL_AMD64_ADDR32NB
    }
    while out.len() % 4 != 0 {
        out.push(0);
    }

    // 符号表：一个节符号（.rsrc），storage class STATIC
    let sym_ptr = out.len() as u32;
    out.extend_from_slice(b".rsrc\0\0\0");
    out.extend_from_slice(&0u32.to_le_bytes()); // Value
    out.extend_from_slice(&1i16.to_le_bytes()); // SectionNumber
    out.extend_from_slice(&0u16.to_le_bytes()); // Type
    out.push(3); // StorageClass = IMAGE_SYM_CLASS_STATIC
    out.push(0); // NumberOfAuxSymbols
    // 字符串表（仅长度 4）
    out.extend_from_slice(&4u32.to_le_bytes());

    let nsyms: u32 = 1;
    out[symbol_table_ptr_pos..symbol_table_ptr_pos + 4].copy_from_slice(&sym_ptr.to_le_bytes());
    out[symbol_table_ptr_pos + 4..symbol_table_ptr_pos + 8].copy_from_slice(&nsyms.to_le_bytes());
    out[reloc_ptr_pos..reloc_ptr_pos + 4].copy_from_slice(&reloc_ptr.to_le_bytes());
    out[reloc_count_pos..reloc_count_pos + 2].copy_from_slice(&reloc_count.to_le_bytes());

    out
}
