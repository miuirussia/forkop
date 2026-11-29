// The editor contract uses this portable JSON Schema subset. Cross-field and
// platform constraints are checked by the core, not repeated in Forkop.
function validate(value, root, incomplete) {
    function check(value, node, path, depth) {
        if (depth > 32 || type(node) != "object") die("Desync: invalid schema at " + path);
        if (node["$ref"] != null) {
            let name = match(node["$ref"], /^#\/\$defs\/([A-Za-z0-9_.-]+)$/);
            if (!name) die("Desync: unsupported schema reference");
            return check(value, root["$defs"]?.[name[1]], path, depth + 1);
        }
        if (!incomplete && "const" in node && value !== node.const) die("Desync: unsupported value at " + path);
        for (let child in node.allOf ?? []) check(value, child, path, depth + 1);
        let variants = node.anyOf ?? node.oneOf;
        if (variants != null) {
            let matches = 0;
            for (let child in variants) {
                try { check(value, child, path, depth + 1); matches++; } catch (e) {}
            }
            if (!matches || (!incomplete && node.oneOf != null && matches != 1)) die("Desync: invalid value at " + path);
        }
        let kind = type(value);
        let expected = node.type;
        if (expected != null && !((expected == "integer" && kind == "int") ||
            (expected == "number" && (kind == "int" || kind == "double")) ||
            (expected == "boolean" && kind == "bool") || expected == kind))
            die("Desync: " + path + " must be " + expected);
        if (kind == "object") {
            for (let key in node.required ?? [])
                if (!(key in value)) die("Desync: " + path + "." + key + " is required");
            for (let key, item in value) {
                let field = node.properties?.[key];
                if (field != null) check(item, field, path + "." + key, depth + 1);
                else if (node.additionalProperties === false) die("Desync: unknown strategy option " + path + "." + key);
            }
        }
        if (kind == "array" && node.items != null)
            for (let i, item in value) check(item, node.items, path + "[" + i + "]", depth + 1);
        if (!incomplete) {
            if (node.enum != null && index(node.enum, value) < 0) die("Desync: unsupported value for " + path);
            if (node.minimum != null && value < node.minimum) die("Desync: " + path + " is below the minimum");
            if (node.maximum != null && value > node.maximum) die("Desync: " + path + " exceeds the maximum");
            if (kind == "array" && ((node.minItems != null && length(value) < node.minItems) ||
                (node.maxItems != null && length(value) > node.maxItems))) die("Desync: invalid array length at " + path);
            if (kind == "string" && node.maxLength != null && length(value) > node.maxLength) die("Desync: string exceeds the maximum length at " + path);
        }
    }
    check(value, root, "strategy", 0);
}
return { validate };
