use std::{
    collections::BTreeSet,
    io::{Read, Seek, SeekFrom},
    sync::LazyLock,
};

use sha2::{Digest, Sha256};
use wasmparser::{
    Chunk, ComponentExternalKind, Encoding, FuncValidatorAllocations, Parser, Payload,
    ValidPayload, Validator, WasmFeatures,
};
use wit_parser::{
    Function, InterfaceId, PackageId, PackageName, Resolve, Type, TypeDefKind, TypeOwner,
    WorldItem, decoding::DecodedWasm,
};

use crate::{
    authority::{IMPORT_AUTHORITIES, import_authority},
    error::{Result, SdkError},
    manifest::{Capability, Permission, RuntimeManifest, RuntimeProfile},
    package::COMPONENT_BYTES_MAX,
    permission::permission_set_hash,
    util::{decode_hex_32, hex, put_u32},
};

pub const COMPONENT_AUTHORITY_METADATA_MAX: usize = 64 * 1024;
pub const COMPONENT_AUTHORITY_METADATA_SECTION_MAX: usize = 32 * 1024;
pub const COMPONENT_NESTING_MAX: usize = 32;
// StarlingMonkey's retained TypeScript profile has thousands of nested core
// sections; this remains a fixed pre-iteration ceiling rather than an unbounded walk.
pub const COMPONENT_SECTIONS_MAX: usize = 65_536;
// Applies cumulatively to the decoded ABI, including repeated edges into the
// same type. Even aliases, which emit no bytes, consume traversal work.
const ABI_DEPTH_MAX: usize = 64;
const ABI_VISITS_MAX: usize = 32_768;
const ABI_BYTES_MAX: usize = 512 * 1024;
// Keep the 0.248 validator proposal set. New proposals are not part of the
// frozen guest/linker contract, even if the SDK decoder understands them.
const COMPONENT_VALIDATION_FEATURES: WasmFeatures = WasmFeatures::all()
    .difference(WasmFeatures::CM_IMPLEMENTS)
    .difference(WasmFeatures::CM_CANON_NAMES)
    .difference(WasmFeatures::CM_FORWARD)
    .difference(WasmFeatures::CM_ACCESSORS)
    .difference(WasmFeatures::ACQUIRE_RELEASE_ATOMICS)
    .difference(WasmFeatures::MULTIBYTE_ARRAY_ACCESS);
pub const REQUIRED_GUEST_EXPORT: &str = "junban:plugin/guest@0.1.0";
pub const RUST_WASI_BASELINE: &[&str] = &[
    "wasi:cli/environment@0.2.6",
    "wasi:cli/exit@0.2.6",
    "wasi:cli/stderr@0.2.6",
    "wasi:io/error@0.2.6",
    "wasi:io/streams@0.2.6",
];
pub const RUST_WASI_ABI_SHA256: &[(&str, &str)] = &[
    (
        "wasi:cli/environment@0.2.6",
        "ff2daa4ad66d87df64e46fbdca0360a7e757dfc9ea546d7fad83310259294947",
    ),
    (
        "wasi:cli/exit@0.2.6",
        "946f1bb8c8fac1d522a3fc0adb07c4288be7be43018d7ac32c5591b5024efd46",
    ),
    (
        "wasi:cli/stderr@0.2.6",
        "2a3074042b3354f77e10acd8ec7ec41d4a99d0a11a5a2fc6977701d1cc08702f",
    ),
    (
        "wasi:io/error@0.2.6",
        "55715af05302db4a7253df123e35f8dd5df22f4c68dedb07673f8d8994abc454",
    ),
    (
        "wasi:io/streams@0.2.6",
        "4a00cb6646e72b260045e0f064db68f1629202aca581d6b1f445d896519bd100",
    ),
];
pub const WIT_SOURCE: &str = include_str!("../wit/plugin.wit");
const CANONICAL_WIT: &str = concat!(
    include_str!("../wit/plugin.wit"),
    include_str!("../wit/history.wit")
);

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ComponentInspection {
    pub imports: Vec<String>,
    pub exports: Vec<String>,
    pub guest_abi_sha256: String,
    pub import_export_fingerprint: String,
    pub authority_metadata_bytes: u64,
}

pub fn inspect_component(
    component_bytes: &[u8],
    manifest: &RuntimeManifest,
) -> Result<ComponentInspection> {
    if component_bytes.is_empty() || component_bytes.len() > COMPONENT_BYTES_MAX {
        return Err(SdkError::Length { field: "component" });
    }
    let metadata_bytes = require_component_encoding_and_metadata_bounds(component_bytes)?;
    Validator::new_with_features(COMPONENT_VALIDATION_FEATURES)
        .validate_all(component_bytes)
        .map_err(|_| SdkError::ComponentMalformed)?;
    let decoded =
        wit_parser::decoding::decode(component_bytes).map_err(|_| SdkError::ComponentMalformed)?;
    inspect_decoded_component(
        decoded,
        manifest.runtime_profile,
        &manifest.requested_capabilities(),
        MissingImportAuthority::Undeclared,
        metadata_bytes,
    )
}

/// Re-inspect a parent-verified component at the child boundary and require
/// every actual Junban import to be present in the exact canonical grant set.
/// Package declaration checks remain the parent's authority; this narrower
/// check prevents a stale or broadened load from reaching compilation/linking.
pub fn inspect_component_for_runtime(
    component_bytes: &[u8],
    runtime_profile: RuntimeProfile,
    grants: &[Permission],
) -> Result<ComponentInspection> {
    permission_set_hash(grants)?;
    if component_bytes.is_empty() || component_bytes.len() > COMPONENT_BYTES_MAX {
        return Err(SdkError::Length { field: "component" });
    }
    let metadata_bytes = require_component_encoding_and_metadata_bounds(component_bytes)?;
    Validator::new_with_features(COMPONENT_VALIDATION_FEATURES)
        .validate_all(component_bytes)
        .map_err(|_| SdkError::ComponentMalformed)?;
    let decoded =
        wit_parser::decoding::decode(component_bytes).map_err(|_| SdkError::ComponentMalformed)?;
    let granted = grants
        .iter()
        .map(|permission| permission.capability)
        .collect();
    inspect_decoded_component(
        decoded,
        runtime_profile,
        &granted,
        MissingImportAuthority::PermissionDenied,
        metadata_bytes,
    )
}

/// Inspect a hard-capped component from a seekable source without requiring a
/// caller-owned component `Vec`.
///
/// The source is consumed only within `component_len`, then restored to its
/// initial position. A bounded first pass performs structural validation and
/// retains Junban's stricter nesting, section-count and custom-metadata ceilings
/// before the dependency decoder receives the already-validated capped input.
pub fn inspect_component_reader<R: Read + Seek>(
    reader: &mut R,
    component_len: u64,
    manifest: &RuntimeManifest,
) -> Result<ComponentInspection> {
    if component_len == 0 || component_len > COMPONENT_BYTES_MAX as u64 {
        return Err(SdkError::Length { field: "component" });
    }
    let start = reader
        .stream_position()
        .map_err(|_| SdkError::ComponentMalformed)?;
    let metadata_bytes = streaming_component_metadata(reader.take(component_len))?;
    reader
        .seek(SeekFrom::Start(start))
        .map_err(|_| SdkError::ComponentMalformed)?;
    let decoded = wit_parser::decoding::decode_reader(reader.take(component_len))
        .map_err(|_| SdkError::ComponentMalformed)?;
    reader
        .seek(SeekFrom::Start(start))
        .map_err(|_| SdkError::ComponentMalformed)?;
    inspect_decoded_component(
        decoded,
        manifest.runtime_profile,
        &manifest.requested_capabilities(),
        MissingImportAuthority::Undeclared,
        metadata_bytes,
    )
}

#[derive(Clone, Copy)]
enum MissingImportAuthority {
    Undeclared,
    PermissionDenied,
}

fn inspect_decoded_component(
    decoded: DecodedWasm,
    runtime_profile: RuntimeProfile,
    capabilities: &BTreeSet<Capability>,
    missing_authority: MissingImportAuthority,
    metadata_bytes: usize,
) -> Result<ComponentInspection> {
    let DecodedWasm::Component(resolve, world_id) = decoded else {
        return Err(SdkError::ComponentEncoding);
    };
    let world = &resolve.worlds[world_id];
    let contract = CANONICAL_ABI.as_ref().map_err(Clone::clone)?;
    let mut budget = AbiBudget::new();
    let mut imports = Vec::with_capacity(world.imports.len());
    for (key, item) in &world.imports {
        let WorldItem::Interface { id, .. } = item else {
            return Err(SdkError::ComponentAuthority {
                field: "non-interface import",
            });
        };
        let name = resolve.name_world_key(key);
        if let Some(authority) = import_authority(&name) {
            let interface = authority
                .interface
                .strip_prefix("junban:plugin/")
                .and_then(|name| name.strip_suffix("@0.1.0"))
                .and_then(|name| {
                    contract.resolve.packages[contract.package]
                        .interfaces
                        .get(name)
                })
                .ok_or(SdkError::ComponentAuthority {
                    field: "embedded WIT import",
                })?;
            validate_junban_import(&resolve, *id, contract, *interface, &mut budget)?;
        } else if let Some(expected) = expected_wasi_fingerprint(&name)?
            && interface_fingerprint(&resolve, *id, &mut budget)? != expected
        {
            return Err(SdkError::ComponentAuthority {
                field: "import ABI",
            });
        }
        imports.push(name);
    }
    imports.sort();
    if imports.windows(2).any(|window| window[0] == window[1]) {
        return Err(SdkError::ComponentAuthority {
            field: "duplicate import",
        });
    }

    let mut exports = Vec::with_capacity(world.exports.len());
    let mut guest_interface = None;
    for (key, item) in &world.exports {
        let name = resolve.name_world_key(key);
        if name == REQUIRED_GUEST_EXPORT {
            let WorldItem::Interface { id, .. } = item else {
                return Err(SdkError::ComponentAuthority {
                    field: "guest export kind",
                });
            };
            guest_interface = Some(id);
        }
        exports.push(name);
    }
    exports.sort();
    if exports != [REQUIRED_GUEST_EXPORT] {
        return Err(SdkError::ComponentAuthority { field: "exports" });
    }
    let guest_interface = guest_interface
        .copied()
        .ok_or(SdkError::ComponentAuthority {
            field: "guest export",
        })?;
    let guest_hash = interface_fingerprint(&resolve, guest_interface, &mut budget)?;
    if guest_hash != contract.guest_fingerprint {
        return Err(SdkError::ComponentAuthority { field: "guest ABI" });
    }
    validate_imports(&imports, runtime_profile, capabilities, missing_authority)?;

    let mut combined = Vec::new();
    put_u32(&mut combined, imports.len())?;
    for import in &imports {
        put_u32(&mut combined, import.len())?;
        combined.extend_from_slice(import.as_bytes());
    }
    put_u32(&mut combined, exports.len())?;
    for export in &exports {
        put_u32(&mut combined, export.len())?;
        combined.extend_from_slice(export.as_bytes());
    }
    combined.extend_from_slice(&guest_hash);
    Ok(ComponentInspection {
        imports,
        exports,
        guest_abi_sha256: hex(&guest_hash),
        import_export_fingerprint: hex(&Sha256::digest(combined)),
        authority_metadata_bytes: u64::try_from(metadata_bytes).map_err(|_| SdkError::Length {
            field: "component metadata",
        })?,
    })
}

fn streaming_component_metadata(mut reader: impl Read) -> Result<usize> {
    let mut parser = Parser::new(0);
    parser.set_features(COMPONENT_VALIDATION_FEATURES);
    let mut validator = Validator::new_with_features(COMPONENT_VALIDATION_FEATURES);
    let mut function_allocations = FuncValidatorAllocations::default();
    let mut parsers = Vec::new();
    let mut buffer = Vec::new();
    let mut eof = false;
    let mut first = true;
    let mut outer_component = false;
    let mut nesting = 0_usize;
    let mut sections = 0_usize;
    let mut metadata_bytes = 0_usize;

    loop {
        let (payload, consumed) = match parser
            .parse(&buffer, eof)
            .map_err(|_| SdkError::ComponentMalformed)?
        {
            Chunk::NeedMoreData(hint) => {
                if eof {
                    return Err(SdkError::ComponentMalformed);
                }
                let read_len = hint.clamp(1, 64 * 1024);
                let old_len = buffer.len();
                buffer.resize(
                    old_len
                        .checked_add(read_len)
                        .ok_or(SdkError::Length { field: "component" })?,
                    0,
                );
                let count = reader
                    .read(&mut buffer[old_len..])
                    .map_err(|_| SdkError::ComponentMalformed)?;
                buffer.truncate(old_len + count);
                eof = count == 0;
                continue;
            }
            Chunk::Parsed { consumed, payload } => (payload, consumed),
        };
        match validator
            .payload(&payload)
            .map_err(|_| SdkError::ComponentMalformed)?
        {
            ValidPayload::Func(function, body) => {
                let mut function = function.into_validator(function_allocations);
                function
                    .validate(&body)
                    .map_err(|_| SdkError::ComponentMalformed)?;
                function_allocations = function.into_allocations();
            }
            ValidPayload::Ok | ValidPayload::Parser(_) | ValidPayload::End(_) => {}
        }
        sections = sections.checked_add(1).ok_or(SdkError::Length {
            field: "component sections",
        })?;
        if sections > COMPONENT_SECTIONS_MAX {
            return Err(SdkError::ComponentAuthority {
                field: "component sections",
            });
        }
        if first {
            first = false;
            match payload {
                Payload::Version {
                    encoding: Encoding::Component,
                    ..
                } => outer_component = true,
                Payload::Version { .. } => return Err(SdkError::ComponentEncoding),
                _ => return Err(SdkError::ComponentMalformed),
            }
        } else {
            match &payload {
                Payload::ModuleSection { parser: nested, .. }
                | Payload::ComponentSection { parser: nested, .. } => {
                    nesting += 1;
                    if nesting > COMPONENT_NESTING_MAX {
                        return Err(SdkError::ComponentAuthority {
                            field: "component nesting",
                        });
                    }
                    parsers.push(parser.clone());
                    parser = nested.clone();
                }
                Payload::CustomSection(section) => {
                    count_metadata_section(&mut metadata_bytes, section.range())?;
                }
                Payload::ComponentImportSection(_) | Payload::ComponentExportSection(_)
                    if nesting == 0 =>
                {
                    check_outer_externs(&payload)?;
                }
                Payload::End(_) => {
                    if let Some(parent) = parsers.pop() {
                        parser = parent;
                        nesting = nesting.saturating_sub(1);
                    } else {
                        buffer.drain(..consumed);
                        if !buffer.is_empty() || !eof {
                            let mut trailing = [0_u8; 1];
                            if !buffer.is_empty()
                                || reader
                                    .read(&mut trailing)
                                    .map_err(|_| SdkError::ComponentMalformed)?
                                    != 0
                            {
                                return Err(SdkError::ComponentMalformed);
                            }
                        }
                        break;
                    }
                }
                _ => {}
            }
        }
        buffer.drain(..consumed);
    }
    if !outer_component {
        return Err(SdkError::ComponentEncoding);
    }
    Ok(metadata_bytes)
}

fn require_component_encoding_and_metadata_bounds(bytes: &[u8]) -> Result<usize> {
    let mut first = true;
    let mut outer_component = false;
    let mut nesting = 0_usize;
    let mut sections = 0_usize;
    let mut metadata_bytes = 0_usize;
    for payload in Parser::new(0).parse_all(bytes) {
        let payload = payload.map_err(|_| SdkError::ComponentMalformed)?;
        sections = sections.checked_add(1).ok_or(SdkError::Length {
            field: "component sections",
        })?;
        if sections > COMPONENT_SECTIONS_MAX {
            return Err(SdkError::ComponentAuthority {
                field: "component sections",
            });
        }
        match &payload {
            Payload::ModuleSection { .. } | Payload::ComponentSection { .. } => {
                nesting += 1;
                if nesting > COMPONENT_NESTING_MAX {
                    return Err(SdkError::ComponentAuthority {
                        field: "component nesting",
                    });
                }
            }
            Payload::End(_) if nesting > 0 => nesting -= 1,
            Payload::CustomSection(section) => {
                count_metadata_section(&mut metadata_bytes, section.range())?;
            }
            Payload::ComponentImportSection(_) | Payload::ComponentExportSection(_)
                if nesting == 0 =>
            {
                check_outer_externs(&payload)?;
            }
            _ => {}
        }
        if first {
            first = false;
            match payload {
                Payload::Version {
                    encoding: Encoding::Component,
                    ..
                } => outer_component = true,
                Payload::Version { .. } => return Err(SdkError::ComponentEncoding),
                _ => return Err(SdkError::ComponentMalformed),
            }
        }
    }
    if !outer_component {
        return Err(SdkError::ComponentEncoding);
    }
    Ok(metadata_bytes)
}

// wasmparser uses 64-bit stream offsets even on 32-bit hosts. Enforce the
// section limit before converting a range to an in-memory byte count.
fn metadata_section_size(range: std::ops::Range<u64>) -> Result<usize> {
    let size = range.end.checked_sub(range.start).ok_or(SdkError::Length {
        field: "component metadata",
    })?;
    if size > COMPONENT_AUTHORITY_METADATA_SECTION_MAX as u64 {
        return Err(SdkError::ComponentAuthority {
            field: "metadata section",
        });
    }
    Ok(size as usize)
}

fn count_metadata_section(total: &mut usize, range: std::ops::Range<u64>) -> Result<()> {
    // Both total and section size were previously bounded.
    *total += metadata_section_size(range)?;
    if *total > COMPONENT_AUTHORITY_METADATA_MAX {
        return Err(SdkError::ComponentAuthority {
            field: "metadata aggregate",
        });
    }
    Ok(())
}

fn check_outer_externs(payload: &Payload<'_>) -> Result<()> {
    // The WIT decoder can omit externs not representable in WIT. Apply the
    // exact names/kinds here as well, before any decoding allocation for them.
    match payload {
        Payload::ComponentImportSection(section) => {
            if section.count() as usize > IMPORT_AUTHORITIES.len() + RUST_WASI_BASELINE.len() {
                return Err(SdkError::ComponentAuthority {
                    field: "component imports",
                });
            }
            for import in section.clone() {
                let import = import.map_err(|_| SdkError::ComponentMalformed)?;
                if import.ty.kind() != ComponentExternalKind::Instance {
                    return Err(SdkError::ComponentAuthority {
                        field: "non-interface import",
                    });
                }
                let name = import.name.name;
                if import_authority(name).is_none() && !RUST_WASI_BASELINE.contains(&name) {
                    return Err(SdkError::ComponentAuthority {
                        field: "unknown import",
                    });
                }
            }
        }
        Payload::ComponentExportSection(section) => {
            if section.count() > 1 {
                return Err(SdkError::ComponentAuthority { field: "exports" });
            }
            for export in section.clone() {
                let export = export.map_err(|_| SdkError::ComponentMalformed)?;
                if export.name.name != REQUIRED_GUEST_EXPORT {
                    return Err(SdkError::ComponentAuthority { field: "exports" });
                }
                if export.kind != ComponentExternalKind::Instance {
                    return Err(SdkError::ComponentAuthority {
                        field: "guest export kind",
                    });
                }
            }
        }
        _ => unreachable!("only component extern sections are checked"),
    }
    Ok(())
}

fn validate_imports(
    imports: &[String],
    runtime_profile: RuntimeProfile,
    capabilities: &BTreeSet<Capability>,
    missing_authority: MissingImportAuthority,
) -> Result<()> {
    let mut wasi = Vec::new();
    for import in imports {
        if import.starts_with("wasi:") {
            wasi.push(import.as_str());
            continue;
        }
        let authority = import_authority(import).ok_or(SdkError::ComponentAuthority {
            field: "unknown import",
        })?;
        if authority
            .capability
            .is_some_and(|capability| !capabilities.contains(&capability))
        {
            return Err(match missing_authority {
                MissingImportAuthority::Undeclared => SdkError::ComponentAuthority {
                    field: "undeclared import",
                },
                MissingImportAuthority::PermissionDenied => SdkError::Permission,
            });
        }
    }
    match runtime_profile {
        RuntimeProfile::Typescript if wasi.is_empty() => Ok(()),
        RuntimeProfile::Rust if wasi == RUST_WASI_BASELINE => Ok(()),
        RuntimeProfile::Typescript | RuntimeProfile::Rust => Err(SdkError::ComponentAuthority {
            field: "runtime profile imports",
        }),
    }
}

struct CanonicalAbi {
    resolve: Resolve,
    package: PackageId,
    guest_fingerprint: [u8; 32],
}

static CANONICAL_ABI: LazyLock<Result<CanonicalAbi>> =
    LazyLock::new(|| {
        let mut resolve = Resolve::default();
        let package = resolve
            .push_str("junban-plugin.wit", CANONICAL_WIT)
            .map_err(|_| SdkError::ComponentAuthority {
                field: "embedded WIT",
            })?;
        let guest = *resolve.packages[package].interfaces.get("guest").ok_or(
            SdkError::ComponentAuthority {
                field: "embedded WIT guest",
            },
        )?;
        let guest_fingerprint = interface_fingerprint(&resolve, guest, &mut AbiBudget::new())?;
        Ok(CanonicalAbi {
            resolve,
            package,
            guest_fingerprint,
        })
    });

fn expected_wasi_fingerprint(name: &str) -> Result<Option<[u8; 32]>> {
    RUST_WASI_ABI_SHA256
        .iter()
        .find_map(|(interface, fingerprint)| (*interface == name).then_some(*fingerprint))
        .map(|fingerprint| {
            decode_hex_32(fingerprint, "WASI ABI fingerprint").map_err(|_| {
                SdkError::ComponentAuthority {
                    field: "embedded WASI ABI",
                }
            })
        })
        .transpose()
}

fn validate_junban_import(
    resolve: &Resolve,
    actual: InterfaceId,
    contract: &'static CanonicalAbi,
    expected: InterfaceId,
    budget: &mut AbiBudget,
) -> Result<()> {
    let actual = &resolve.interfaces[actual];
    let expected = &contract.resolve.interfaces[expected];
    let package = &contract.resolve.packages[contract.package].name;
    // Report only names from our embedded contract, never guest-controlled text.
    let interface = expected.name.as_deref().unwrap_or("Junban");
    let invalid = |member, reason| SdkError::ComponentImportAbi {
        interface,
        member,
        reason,
    };
    if actual.functions.len() > expected.functions.len()
        || actual.types.len() > expected.types.len()
    {
        return Err(invalid("members", "unexpected interface members"));
    }
    // Optimizers can remove unused methods and their type exports. Binding to
    // the interface name does not permit extra members or structural lookalikes.
    for (name, function) in &actual.functions {
        let mut fingerprint = AbiFingerprint::new(budget, Some(package));
        fingerprint.text(name)?;
        let (member, canonical) = expected
            .functions
            .get_key_value(name)
            .ok_or_else(|| invalid("function", "unknown function"))?;
        fingerprint
            .function(resolve, function)
            .map_err(|error| match error {
                SdkError::ComponentAuthority {
                    field: "import ABI",
                } => invalid(member.as_str(), "wrong nominal type owner"),
                other => other,
            })?;
        let actual = fingerprint.finish();
        let mut fingerprint = AbiFingerprint::new(budget, Some(package));
        fingerprint.text(name)?;
        fingerprint.function(&contract.resolve, canonical)?;
        if actual != fingerprint.finish() {
            return Err(invalid(member.as_str(), "wrong function signature"));
        }
    }
    for (name, id) in &actual.types {
        let mut fingerprint = AbiFingerprint::new(budget, Some(package));
        fingerprint.text(name)?;
        let (member, &canonical) = expected
            .types
            .get_key_value(name)
            .ok_or_else(|| invalid("type", "unknown type"))?;
        fingerprint
            .ty(resolve, Type::Id(*id), 0)
            .map_err(|error| match error {
                SdkError::ComponentAuthority {
                    field: "import ABI",
                } => invalid(member.as_str(), "wrong nominal type owner"),
                other => other,
            })?;
        let actual = fingerprint.finish();
        let mut fingerprint = AbiFingerprint::new(budget, Some(package));
        fingerprint.text(name)?;
        fingerprint.ty(&contract.resolve, Type::Id(canonical), 0)?;
        if actual != fingerprint.finish() {
            return Err(invalid(member.as_str(), "wrong type definition"));
        }
    }
    Ok(())
}

fn interface_fingerprint(
    resolve: &Resolve,
    interface_id: InterfaceId,
    budget: &mut AbiBudget,
) -> Result<[u8; 32]> {
    // Retain exactly the frozen guest/WASI encoding, without buffering it.
    let interface = &resolve.interfaces[interface_id];
    let mut out = AbiFingerprint::new(budget, None);
    out.count(interface.functions.len())?;
    for (name, function) in &interface.functions {
        out.text(name)?;
        out.function(resolve, function)?;
    }
    Ok(out.finish())
}

struct AbiBudget {
    visits_left: usize,
    bytes_left: usize,
}

impl AbiBudget {
    const fn new() -> Self {
        Self {
            visits_left: ABI_VISITS_MAX,
            bytes_left: ABI_BYTES_MAX,
        }
    }
}

struct AbiFingerprint<'a> {
    digest: Sha256,
    budget: &'a mut AbiBudget,
    nominal_package: Option<&'a PackageName>,
}

impl<'a> AbiFingerprint<'a> {
    fn new(budget: &'a mut AbiBudget, nominal_package: Option<&'a PackageName>) -> Self {
        Self {
            digest: Sha256::new(),
            budget,
            nominal_package,
        }
    }

    fn finish(self) -> [u8; 32] {
        self.digest.finalize().into()
    }

    fn visit(&mut self, depth: usize) -> Result<()> {
        if depth > ABI_DEPTH_MAX {
            return Err(SdkError::ComponentAuthority { field: "ABI depth" });
        }
        self.budget.visits_left =
            self.budget
                .visits_left
                .checked_sub(1)
                .ok_or(SdkError::ComponentAuthority {
                    field: "ABI traversal",
                })?;
        Ok(())
    }

    fn bytes(&mut self, bytes: &[u8]) -> Result<()> {
        self.budget.bytes_left = self
            .budget
            .bytes_left
            .checked_sub(bytes.len())
            .ok_or(SdkError::ComponentAuthority { field: "ABI bytes" })?;
        self.digest.update(bytes);
        Ok(())
    }

    fn count(&mut self, count: usize) -> Result<()> {
        let count = u32::try_from(count)
            .map_err(|_| SdkError::ComponentAuthority { field: "ABI bytes" })?;
        self.bytes(&count.to_be_bytes())
    }

    fn text(&mut self, text: &str) -> Result<()> {
        self.count(text.len())?;
        self.bytes(text.as_bytes())
    }

    fn function(&mut self, resolve: &Resolve, function: &Function) -> Result<()> {
        use wit_parser::FunctionKind;

        self.visit(0)?;
        let (kind, resource) = match function.kind {
            FunctionKind::Freestanding => (b"freestanding;".as_slice(), None),
            FunctionKind::Method(resource) => (b"method;".as_slice(), Some(resource)),
            FunctionKind::Static(resource) => (b"static;".as_slice(), Some(resource)),
            FunctionKind::Constructor(resource) => (b"constructor;".as_slice(), Some(resource)),
            FunctionKind::AsyncFreestanding
            | FunctionKind::AsyncMethod(_)
            | FunctionKind::AsyncStatic(_) => {
                return Err(SdkError::ComponentAuthority {
                    field: "async function kind",
                });
            }
            FunctionKind::Getter
            | FunctionKind::Setter
            | FunctionKind::MethodGetter(_)
            | FunctionKind::MethodSetter(_)
            | FunctionKind::StaticGetter(_)
            | FunctionKind::StaticSetter(_) => {
                return Err(SdkError::ComponentAuthority {
                    field: "accessor function kind",
                });
            }
        };
        self.bytes(kind)?;
        if let Some(resource) = resource {
            self.ty(resolve, Type::Id(resource), 1)?;
        }
        self.count(function.params.len())?;
        for parameter in &function.params {
            self.text(&parameter.name)?;
            self.ty(resolve, parameter.ty, 1)?;
        }
        self.optional_type(resolve, function.result, 1)
    }

    fn ty(&mut self, resolve: &Resolve, ty: Type, depth: usize) -> Result<()> {
        self.visit(depth)?;
        let token =
            match ty {
                Type::Bool => b"bool;".as_slice(),
                Type::U8 => b"u8;".as_slice(),
                Type::U16 => b"u16;".as_slice(),
                Type::U32 => b"u32;".as_slice(),
                Type::U64 => b"u64;".as_slice(),
                Type::S8 => b"s8;".as_slice(),
                Type::S16 => b"s16;".as_slice(),
                Type::S32 => b"s32;".as_slice(),
                Type::S64 => b"s64;".as_slice(),
                Type::F32 | Type::F64 => {
                    return Err(SdkError::ComponentAuthority { field: "float ABI" });
                }
                Type::Char => b"char;".as_slice(),
                Type::String => b"string;".as_slice(),
                Type::ErrorContext => {
                    return Err(SdkError::ComponentAuthority {
                        field: "error-context ABI",
                    });
                }
                Type::Id(id) => {
                    let definition = &resolve.types[id];
                    let child_depth = depth + 1;
                    // Source-level aliases can be erased, but their final named
                    // record, enum, variant, etc. must come from the right owner.
                    if let TypeDefKind::Type(aliased) = definition.kind {
                        return self.ty(resolve, aliased, child_depth);
                    }
                    self.text(definition.name.as_deref().unwrap_or(""))?;
                    if let (Some(package), Some(_)) = (self.nominal_package, &definition.name) {
                        let TypeOwner::Interface(owner) = definition.owner else {
                            return Err(SdkError::ComponentAuthority {
                                field: "import ABI",
                            });
                        };
                        let interface = &resolve.interfaces[owner];
                        if interface
                            .package
                            .is_none_or(|id| &resolve.packages[id].name != package)
                        {
                            return Err(SdkError::ComponentAuthority {
                                field: "import ABI",
                            });
                        }
                        self.text(interface.name.as_deref().ok_or(
                            SdkError::ComponentAuthority {
                                field: "import ABI",
                            },
                        )?)?;
                    }
                    return self.type_definition(resolve, &definition.kind, child_depth);
                }
            };
        self.bytes(token)
    }

    fn type_definition(
        &mut self,
        resolve: &Resolve,
        kind: &TypeDefKind,
        depth: usize,
    ) -> Result<()> {
        match kind {
            TypeDefKind::Record(record) => {
                self.bytes(b"record;")?;
                self.count(record.fields.len())?;
                for field in &record.fields {
                    self.text(&field.name)?;
                    self.ty(resolve, field.ty, depth)?;
                }
            }
            TypeDefKind::Flags(flags) => {
                self.bytes(b"flags;")?;
                self.count(flags.flags.len())?;
                for flag in &flags.flags {
                    self.text(&flag.name)?;
                }
            }
            TypeDefKind::Tuple(tuple) => {
                self.bytes(b"tuple;")?;
                self.count(tuple.types.len())?;
                for ty in &tuple.types {
                    self.ty(resolve, *ty, depth)?;
                }
            }
            TypeDefKind::Variant(variant) => {
                self.bytes(b"variant;")?;
                self.count(variant.cases.len())?;
                for case in &variant.cases {
                    self.text(&case.name)?;
                    self.optional_type(resolve, case.ty, depth)?;
                }
            }
            TypeDefKind::Enum(enumeration) => {
                self.bytes(b"enum;")?;
                self.count(enumeration.cases.len())?;
                for case in &enumeration.cases {
                    self.text(&case.name)?;
                }
            }
            TypeDefKind::Option(ty) => {
                self.bytes(b"option;")?;
                self.ty(resolve, *ty, depth)?;
            }
            TypeDefKind::Result(result) => {
                self.bytes(b"result;")?;
                self.optional_type(resolve, result.ok, depth)?;
                self.optional_type(resolve, result.err, depth)?;
            }
            TypeDefKind::List(ty) => {
                self.bytes(b"list;")?;
                self.ty(resolve, *ty, depth)?;
            }
            TypeDefKind::Type(_) => unreachable!("aliases handled before definitions"),
            TypeDefKind::Resource => self.bytes(b"resource;")?,
            TypeDefKind::Handle(handle) => {
                use wit_parser::Handle;
                let resource = match handle {
                    Handle::Own(resource) => {
                        self.bytes(b"own;")?;
                        resource
                    }
                    Handle::Borrow(resource) => {
                        self.bytes(b"borrow;")?;
                        resource
                    }
                };
                self.ty(resolve, Type::Id(*resource), depth)?;
            }
            TypeDefKind::Map(_, _)
            | TypeDefKind::FixedLengthList(_, _)
            | TypeDefKind::Future(_)
            | TypeDefKind::Stream(_)
            | TypeDefKind::Unknown => {
                return Err(SdkError::ComponentAuthority {
                    field: "unsupported ABI type",
                });
            }
        }
        Ok(())
    }

    fn optional_type(&mut self, resolve: &Resolve, ty: Option<Type>, depth: usize) -> Result<()> {
        if let Some(ty) = ty {
            self.bytes(&[1])?;
            self.ty(resolve, ty, depth)
        } else {
            self.bytes(&[0])
        }
    }
}

#[must_use]
pub fn capability_for_import(interface: &str) -> Option<Option<Capability>> {
    import_authority(interface).map(|authority| authority.capability)
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    fn leb(mut value: usize, output: &mut Vec<u8>) {
        loop {
            let mut byte = (value & 0x7f) as u8;
            value >>= 7;
            if value != 0 {
                byte |= 0x80;
            }
            output.push(byte);
            if value == 0 {
                break;
            }
        }
    }

    fn append_custom_section(component: &mut Vec<u8>, name: &[u8], data_len: usize) {
        let mut payload = Vec::new();
        leb(name.len(), &mut payload);
        payload.extend_from_slice(name);
        payload.resize(payload.len() + data_len, 0);
        component.push(0);
        leb(payload.len(), component);
        component.extend_from_slice(&payload);
    }

    fn bare_component() -> Vec<u8> {
        b"\0asm\x0d\0\x01\0".to_vec()
    }

    fn core_resource_baseline(component: &[u8]) -> (u32, u32, u32, u64, u64) {
        let mut instances = 0;
        let mut memories = 0;
        let mut tables = 0;
        let mut largest_memory_pages = 0;
        let mut largest_table = 0;
        for payload in wasmparser::Parser::new(0).parse_all(component) {
            match payload.unwrap() {
                wasmparser::Payload::InstanceSection(section) => instances += section.count(),
                wasmparser::Payload::MemorySection(section) => {
                    memories += section.count();
                    for memory in section {
                        largest_memory_pages = largest_memory_pages.max(memory.unwrap().initial);
                    }
                }
                wasmparser::Payload::TableSection(section) => {
                    tables += section.count();
                    for table in section {
                        largest_table = largest_table.max(table.unwrap().ty.initial);
                    }
                }
                _ => {}
            }
        }
        (
            instances,
            memories,
            tables,
            largest_memory_pages,
            largest_table,
        )
    }

    #[test]
    fn retained_consumers_prove_exact_core_resource_count_baselines() {
        let rust = include_bytes!("../consumers/rust/rust-consumer.wasm");
        let typescript =
            include_bytes!("../consumers/typescript/artifacts/typescript-consumer.wasm");
        assert_eq!(core_resource_baseline(rust), (14, 1, 2, 17, 60));
        assert_eq!(core_resource_baseline(typescript), (9, 1, 2, 179, 7_693));
    }

    #[test]
    fn custom_section_name_bytes_count_toward_section_and_aggregate_bounds() {
        // Oversized unknown name alone (near-empty data) must hit the per-section cap.
        let mut oversized_name = bare_component();
        let name = vec![b'n'; COMPONENT_AUTHORITY_METADATA_SECTION_MAX + 1];
        append_custom_section(&mut oversized_name, &name, 0);
        let oversized_error = Err(SdkError::ComponentAuthority {
            field: "metadata section",
        });
        assert_eq!(
            require_component_encoding_and_metadata_bounds(&oversized_name),
            oversized_error
        );
        assert_eq!(
            streaming_component_metadata(Cursor::new(&oversized_name)),
            oversized_error
        );

        // Data alone stays under the 64 KiB aggregate, but counting name bytes
        // (plus name-length prefixes in the custom-section payload range) exceeds it.
        let long_name = vec![b'n'; 64]; // single-byte LEB name length
        let name_len_leb = 1_usize;
        let data_each = COMPONENT_AUTHORITY_METADATA_SECTION_MAX - name_len_leb - long_name.len();
        let section_size = name_len_leb + long_name.len() + data_each;
        assert_eq!(section_size, COMPONENT_AUTHORITY_METADATA_SECTION_MAX);
        let mut aggregate_names = bare_component();
        append_custom_section(&mut aggregate_names, &long_name, data_each);
        append_custom_section(&mut aggregate_names, &long_name, data_each);
        append_custom_section(&mut aggregate_names, &long_name, 0);
        let data_only = data_each.checked_mul(2).unwrap();
        assert!(data_only <= COMPONENT_AUTHORITY_METADATA_MAX);
        let counted = section_size
            .checked_mul(2)
            .and_then(|value| value.checked_add(name_len_leb + long_name.len()))
            .unwrap();
        assert!(counted > COMPONENT_AUTHORITY_METADATA_MAX);
        assert_eq!(
            require_component_encoding_and_metadata_bounds(&aggregate_names),
            Err(SdkError::ComponentAuthority {
                field: "metadata aggregate",
            })
        );

        // Ordinary small name/producers sections still admit under both caps.
        let mut ordinary = bare_component();
        append_custom_section(&mut ordinary, b"name", 16);
        append_custom_section(&mut ordinary, b"producers", 16);
        let total = require_component_encoding_and_metadata_bounds(&ordinary).unwrap();
        assert_eq!(
            streaming_component_metadata(Cursor::new(&ordinary)).unwrap(),
            total
        );
        assert!(total > 32);
        assert!(total <= COMPONENT_AUTHORITY_METADATA_MAX);

        // Bounds helper is reached from the public inspection pre-check path too.
        let mut encoded = bare_component();
        append_custom_section(
            &mut encoded,
            b"unknown-metadata",
            COMPONENT_AUTHORITY_METADATA_SECTION_MAX + 1,
        );
        assert!(matches!(
            require_component_encoding_and_metadata_bounds(&encoded),
            Err(SdkError::ComponentAuthority {
                field: "metadata section"
            })
        ));
    }

    #[test]
    fn component_abi_subset_rejects_wrong_member_signature_and_nominal_owner() {
        let contract = CANONICAL_ABI.as_ref().unwrap();
        let storage = contract.resolve.packages[contract.package].interfaces["host-storage"];
        for (source, valid) in [
            (
                WIT_SOURCE.replace(
                    "  list-kv: func(cursor: option<string>, limit: u8) -> result<kv-page, host-error>;\n",
                    "",
                ),
                true,
            ),
            (WIT_SOURCE.replace("get-kv: func", "new-kv: func"), false),
            (WIT_SOURCE.replace("get-kv: func", "peek: func(); get-kv: func"), false),
            (
                WIT_SOURCE.replace("get-kv: func(keys:", "get-kv: func(cursor:"),
                false,
            ),
            (
                WIT_SOURCE.replace("get-kv: func(keys: list<string>)", "get-kv: func(keys: string)"),
                false,
            ),
            (
                WIT_SOURCE.replace(
                    "use types.{kv-entry, kv-page, host-error};",
                    "use types.{kv-page, host-error}; record kv-entry { key: string, value: list<u8> }",
                ),
                false,
            ),
        ] {
            let mut resolve = Resolve::default();
            let package = resolve.push_str("subset.wit", &source).unwrap();
            let actual = resolve.packages[package].interfaces["host-storage"];
            let inspected =
                validate_junban_import(&resolve, actual, contract, storage, &mut AbiBudget::new());
            if valid {
                assert_eq!(inspected, Ok(()));
            } else {
                assert!(matches!(
                    inspected,
                    Err(SdkError::ComponentImportAbi { interface: "host-storage", .. })
                ));
            }
        }
    }

    #[test]
    fn author_diagnostic_names_the_canonical_function_not_untrusted_types() {
        let contract = CANONICAL_ABI.as_ref().unwrap();
        let expected = contract.resolve.packages[contract.package].interfaces["host-completions"];
        let mut resolve = Resolve::default();
        let source = CANONICAL_WIT.replace("window: option<completion-window>", "window: string");
        let package = resolve.push_str("wrong-signature.wit", &source).unwrap();
        let actual = resolve.packages[package].interfaces["host-completions"];
        let error =
            validate_junban_import(&resolve, actual, contract, expected, &mut AbiBudget::new())
                .unwrap_err();
        assert_eq!(
            error.to_string(),
            "component import `host-completions/count-completed`: wrong function signature"
        );
    }

    #[test]
    fn component_abi_budget_counts_shared_expansions_depth_and_bytes() {
        use std::fmt::Write as _;

        let mut resolve = Resolve::default();
        let mut source = String::from(
            "package fixture:abi; interface sample {\
             type unit = list<u8>; type pair = tuple<unit, unit>;",
        );
        for level in 0..=ABI_DEPTH_MAX {
            let child = if level == 0 {
                "pair".to_owned()
            } else {
                format!("layer{}", level - 1)
            };
            write!(source, "type layer{level} = list<{child}>;").unwrap();
        }
        source.push('}');
        let package = resolve.push_str("budget.wit", &source).unwrap();
        let types = &resolve.interfaces[resolve.packages[package].interfaces["sample"]].types;
        let pair = Type::Id(types["pair"]);
        let mut sufficient = AbiBudget {
            visits_left: 5,
            bytes_left: ABI_BYTES_MAX,
        };
        assert!(
            AbiFingerprint::new(&mut sufficient, None)
                .ty(&resolve, pair, 0)
                .is_ok()
        );
        let mut short = AbiBudget {
            visits_left: 4,
            bytes_left: ABI_BYTES_MAX,
        };
        assert_eq!(
            AbiFingerprint::new(&mut short, None).ty(&resolve, pair, 0),
            Err(SdkError::ComponentAuthority {
                field: "ABI traversal"
            }),
        );
        let mut byte_limited = AbiBudget {
            visits_left: ABI_VISITS_MAX,
            bytes_left: 7,
        };
        assert_eq!(
            AbiFingerprint::new(&mut byte_limited, None).ty(&resolve, pair, 0),
            Err(SdkError::ComponentAuthority { field: "ABI bytes" }),
        );
        let deep = Type::Id(types[&format!("layer{ABI_DEPTH_MAX}")]);
        assert_eq!(
            AbiFingerprint::new(&mut AbiBudget::new(), None).ty(&resolve, deep, 0),
            Err(SdkError::ComponentAuthority { field: "ABI depth" }),
        );
    }
}
