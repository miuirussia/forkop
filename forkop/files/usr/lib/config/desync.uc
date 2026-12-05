// Strategy syntax and semantics belong to the installed core. Forkop owns only
// the bounded JSON envelope and the socket/routing fields supplied by its generator.
let common = require("core.common");
let exec = require("core.exec");
let features = require("singbox.features");
let schema = require("config.desync_schema");
const REQUIRED_VERSION = features.DESYNC_REQUIRED_VERSION;

function invalid(message) { die("Desync: " + message); }
function validate(options, incomplete, capabilities) {
    if (type(options) != "object") invalid("desync_options must be a JSON object");
    if (length(sprintf("%J", options)) > 32768) invalid("strategy exceeds 32 KiB");
    let caps = capabilities ?? features.desync_capabilities();
    let contract = caps?.schema;
    let fields = options;
    if (caps?.editor_version == 2 && type(options.strategy) == "string") { fields = { ...options }; delete fields.strategy; }
    if (contract != null) schema.validate(fields, contract, incomplete);
    return options;
}
function core(verb, value) {
    let result = exec.combined([ features.paths.binary, "desync", verb, value ]);
    if (result.status != 0) invalid(trim(result.output) || "installed core rejected the strategy");
    let options = common.parse_json(result.output);
    if (type(options) != "object") invalid("installed core did not return strategy options");
    return options;
}
function import_strategy(text) {
    if (type(text) != "string" || length(text) > 32768) invalid("invalid imported strategy");
    if (features.desync_capabilities()?.editor_version == 2 && substr(trim(text), 0, 1) == "{") {
        let envelope = common.parse_json(text);
        if (type(envelope?.strategy) == "string") {
            let embedded = envelope.strategy; delete envelope.strategy;
            return validate({ ...core("import", embedded), ...envelope }, true);
        }
    }
    return validate(core("import", text), true);
}
function export_strategy(options) {
    validate(options);
    let tokens = [];
    for (let key in sort(keys(options))) {
        if (key == "strategy") invalid("expand an imported strategy before export");
        push(tokens, key + "=" + sprintf("%J", options[key]));
    }
    return join(" ", tokens);
}
function options(section, capabilities) {
    let result = common.parse_json(common.option(section, "desync_options", "{}"));
    validate(result, true, capabilities);
    let embedded = result.strategy;
    delete result.strategy;
    if (embedded != null) result = { ...import_strategy(embedded), ...result };
    if (result.preset == null) result.preset = "auto";
    return validate(result, false, capabilities);
}
function support_problem(current, capabilities) {
    if (!features.desync_version_supported(current))
        return "Desync requires sing-box-forkop " + REQUIRED_VERSION + " or newer";
    if (!features.desync_capabilities_supported(capabilities))
        return type(capabilities?.reason) == "string" && capabilities.reason != "" ? capabilities.reason : "This core does not advertise the supported Desync editor contract";
    return "";
}
function check_core(options) { return core("check", sprintf("%J", options)); }
return { REQUIRED_VERSION, validate, import_strategy, export_strategy, options, support_problem, check_core };
