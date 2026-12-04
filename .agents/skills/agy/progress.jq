(select(.event == "step_update" and .step_update.step_type == "tool" and .step_update.state != "ACTIVE")
  | "\(.step_update.state) \(.step_update.tool_name) \(.step_update.tool_info.parameters | tostring | .[0:160])"),
(select(.event == "result")
  | "result \(.result.status) \(.result.finished_reason // "") denied=\(.result.denied_actions // [] | map(.action) | join(","))")
