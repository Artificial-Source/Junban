use std::{env, fmt::Write as _, fs, path::PathBuf};

// The same parser also serves full catalog discovery, which uses the schema fields.
#[allow(dead_code)]
#[path = "src/catalog/operations.rs"]
mod operations;

fn main() {
    println!("cargo::rerun-if-changed=../../openapi/junban-v1.json");
    println!("cargo::rerun-if-changed=src/catalog/operations.rs");
    println!("cargo::rerun-if-changed=build.rs");
    let doc = operations::parse_openapi().expect("parse the checked OpenAPI artifact");
    let ops = operations::iter_operations(&doc, operations::EXCLUDED_OPERATION_IDS)
        .expect("read catalog operations");
    let mut code = String::from("match name {\n");
    for op in &ops {
        writeln!(
            code,
            "{id:?} => route({id:?}, {method:?}, {path:?}, &{path_params:?}, &{query_params:?}, {key}),",
            id = op.operation_id,
            method = op.method,
            path = op.path,
            path_params = operations::path_param_names(op),
            query_params = operations::query_param_names(op),
            key = op.requires_idempotency,
        )
        .unwrap();
    }
    code.push_str("_ => None,\n}\n");
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("dispatch.rs"),
        code,
    )
    .unwrap();
}
