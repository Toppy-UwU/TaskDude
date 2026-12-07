# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Podch and TaskDude contributors
"""Demo data (only used when TASKDUDE_SEED_DEMO=1 and the DB is empty). Names and project numbers are samples."""
from datetime import date, timedelta

from . import db
from .templates import DEFAULT_TEMPLATES
from .main import (NoteIn, ProjectIn, SiteIn, SubtaskIn, TaskIn, create_note, create_project,
                   create_site, create_subtask, create_task)


def d(days: int) -> str:
    return (date.today() + timedelta(days=days)).isoformat()


def _tpl_id(key):
    if not key:
        return None
    with db.tx() as conn:
        r = conn.execute("SELECT id FROM templates WHERE name = ?", (DEFAULT_TEMPLATES[key]["label"],)).fetchone()
    return r[0] if r else None


_pos = [0]


def task(pid, title, status="todo", priority="med", due=None, tags="", template=None, subs=(), tick=0, note=None):
    _pos[0] += 1
    tid = create_task(TaskIn(project_id=pid, title=title, status=status, priority=priority, position=_pos[0],
                             due_date=d(due) if due is not None else None, tags=tags, template_id=_tpl_id(template)))["id"]
    for s in subs:
        create_subtask(SubtaskIn(task_id=tid, title=s))
    if tick:
        with db.tx() as conn:
            ids = [r[0] for r in conn.execute(
                "SELECT id FROM subtasks WHERE task_id = ? ORDER BY position, id LIMIT ?", (tid, tick))]
            conn.executemany("UPDATE subtasks SET done = 1 WHERE id = ?", [(i,) for i in ids])
    if note:
        create_note(NoteIn(task_id=tid, body=note))
    return tid


def seed_if_empty():
    with db.tx() as conn:
        if conn.execute("SELECT COUNT(*) FROM sites").fetchone()[0]:
            return

    # ------------------------------------------------------------ Acme Bank
    acme = create_site(SiteIn(name="Acme Bank", contact="K. Somchai (IT Sec lead) - ext 2231",
                              access="GlobalProtect VPN -> jump host 10.10.5.20 (RDP)",
                              maint_window="Sat 22:00-02:00", cred_ref="vault: acme/*"))["id"]
    create_note(NoteIn(site_id=acme, body="Change requests go through ServiceNow, CAB every Thursday.\n"
                                          "Always CC **network team** on firewall changes."))

    siem = create_project(ProjectIn(site_id=acme, name="SIEM project", project_no="PRJ-2026-031",
                                    start_date=d(-40), due_date=d(60)))["id"]
    task(siem, "FortiAnalyzer upgrade 7.6.6 -> 7.6.8", "in_progress", "high", 6, "fortinet,faz", "upgrade", tick=6,
         note="Baseline captured:\n```\nget system status\nVersion: FortiAnalyzer-VM64 v7.6.6\nHA Mode: Standalone\n```\n"
              "Disk 61%, OK. CR approved for Saturday window.")
    task(siem, "Splunk SOAR upgrade 8.7.0 -> 8.8.0", "todo", "med", 20, "splunk,soar", "upgrade")
    task(siem, "Onboard Palo Alto firewall logs", "pending", "high", 3, "paloalto,onboarding",
         subs=["Syslog profile on PAN", "Open UDP/TCP 514 to HF", "Install PAN add-on", "Validate CIM mapping"], tick=1,
         note="Waiting for customer network team to open syslog port to the heavy forwarder.")
    task(siem, "Monthly SIEM health check report (Nov)", "done", "low", -3, "report")
    task(siem, "Monthly SIEM health check report (Dec)", "new", "low", 12, "report")
    task(siem, "Use case: impossible travel alert tuning", "todo", "med", 9, "usecase")

    net = create_project(ProjectIn(site_id=acme, name="Network Switch project", project_no="PRJ-2026-044",
                                   start_date=d(-20), due_date=d(45)))["id"]
    task(net, "Site survey + port mapping", "done", "med", -10, "survey")
    task(net, "Core switch config template", "in_progress", "high", 2, "config")
    task(net, "Firmware baseline + PSIRT check", "todo", "high", 5, "firmware")
    task(net, "Install core switches (DC1)", "blocked", "crit", -1, "install",
         note="Blocked: hardware delivery delayed by distributor, new ETA unknown.")
    task(net, "Decommission old access switches", "new", "low", None, "decom")
    task(net, "Port mirroring for NDR sensor", "cancelled", "low", None, "ndr",
         note="Customer dropped NDR from scope.")

    # ------------------------------------------------------------ Globex Retail
    globex = create_site(SiteIn(name="Globex Retail", contact="N. Pim (SOC manager)",
                                access="On-site only, badge at B2 security desk",
                                maint_window="Sun 01:00-05:00", cred_ref="vault: globex/*"))["id"]
    ueba = create_project(ProjectIn(site_id=globex, name="Splunk UEBA project", project_no="PRJ-2026-052",
                                    start_date=d(-14), due_date=d(30)))["id"]
    task(ueba, "UEBA on-prem install (ES 8.8)", "in_progress", "high", 5, "splunk,ueba", "install", tick=4)
    aid = task(ueba, "Asset & identity setup", "pending", "high", 1, "splunk,es,asset-identity",
               subs=["Get CMDB export from customer", "Get AD/HR identity export", "Build lookups + configure A&I"])
    with db.tx() as conn:
        s1 = conn.execute("SELECT id FROM subtasks WHERE task_id = ? ORDER BY position LIMIT 1", (aid,)).fetchone()[0]
    create_note(NoteIn(subtask_id=s1, body="Asked N. Pim on Monday, CMDB owner is on leave until next week."))
    task(ueba, "Open firewall port 8089 to search head", "blocked", "high", -2, "firewall",
         note="Ticket NET-4471 with customer network team, no update yet.")
    task(ueba, "UEBA training: users (1 day)", "todo", "med", 14, "training", "training")
    task(ueba, "UEBA training: admins (1 day)", "new", "med", 15, "training", "training")

    # ------------------------------------------------------------ Home Lab
    lab = create_site(SiteIn(name="Home Lab", access="LAN 192.168.10.0/24", cred_ref="vault: lab/*"))["id"]
    infra = create_project(ProjectIn(site_id=lab, name="Lab infrastructure"))["id"]
    task(infra, "R640: ESXi -> Proxmox VE", "in_progress", "med", 14, "proxmox",
         subs=["Inventory VMs + export configs", "Backup all VMs", "Install Proxmox VE, storage + vmbr",
               "Migrate VMs with import wizard"], tick=1)
    task(infra, "OpenWrt on FortiGate 50E: firewall zones + rules", "todo", "low", None, "openwrt")
