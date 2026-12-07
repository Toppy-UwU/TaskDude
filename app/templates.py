# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Podch and TaskDude contributors
"""Default checklist templates, copied into the DB on first start. After that, edit them in Settings.
"""

DEFAULT_TEMPLATES: dict[str, dict] = {
    "upgrade": {
        "label": "Version upgrade",
        "subtasks": [
            "Read release notes + known issues for target version",
            "Check vendor PSIRT advisories for target version",
            "Confirm supported upgrade path (intermediate versions?)",
            "Check HA / cluster health, disk space, license",
            "Submit change request + confirm maintenance window",
            "Export full config backup (store off-box)",
            "Snapshot VM (if virtual)",
            "Upload image / package, verify checksum",
            "Run upgrade along the path, watch console",
            "Post-check: version, services, log ingestion, integrations",
            "Rollback plan documented",
            "Update customer doc + close change request",
        ],
    },
    "install": {
        "label": "New install / deployment",
        "subtasks": [
            "Collect requirements + sizing",
            "Request IPs / DNS / NTP / firewall rules",
            "Verify connectivity",
            "Deploy OS / appliance + application",
            "Apply baseline config",
            "Onboard data sources / integrations",
            "Hardening: default creds -> vault, disable unused services",
            "Write as-built doc",
            "Handover walkthrough with customer",
        ],
    },
    "training": {
        "label": "Training session",
        "subtasks": [
            "Confirm audience, date, duration",
            "Agenda agreed with customer",
            "Lab / demo environment ready and tested",
            "Slides + hands-on guide",
            "Deliver session + attendance list",
            "Send materials, collect feedback",
        ],
    },
    "incident": {
        "label": "Incident response",
        "subtasks": [
            "Triage: confirm, scope assets/accounts, set severity",
            "Containment: isolate hosts, block IOCs, reset accounts",
            "Evidence collection (chain of custody)",
            "Eradication + recovery",
            "Timeline + lessons learned",
            "Final report to customer",
        ],
    },
    "change": {
        "label": "Change request (generic)",
        "subtasks": [
            "Prepare change plan + rollback",
            "Submit CR, get approval",
            "Implement in maintenance window",
            "Verify + notify",
            "Close CR",
        ],
    },
}
