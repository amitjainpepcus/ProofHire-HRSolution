"""
claim_legacy_records.py - Admin-reviewed ownership tool for pre-auth SQLite rows.

Legacy records created before Supabase authentication have `user_id IS NULL`.
They are preserved in SQLite and never exposed or assigned automatically to
arbitrary users. Use this script to inspect or explicitly assign them after
confirming the target Supabase user ID (`sub` UUID).

Examples:
  python claim_legacy_records.py --list
  python claim_legacy_records.py --user-id <supabase-user-uuid> --dry-run
  python claim_legacy_records.py --user-id <supabase-user-uuid> --confirm
"""

import argparse
import json
from database import claim_legacy_records, get_legacy_ownership_summary, init_db


def main() -> None:
    parser = argparse.ArgumentParser(description="Inspect or claim pre-auth ProofHire legacy records.")
    parser.add_argument("--list", action="store_true", help="List unclaimed legacy row counts and audit status.")
    parser.add_argument("--user-id", type=str, help="Verified Supabase user UUID (`sub` claim) to assign ownership to.")
    parser.add_argument(
        "--tables",
        nargs="+",
        choices=["job_masters", "jobs", "candidates"],
        help="Optional subset of tables to claim (default: all).",
    )
    parser.add_argument("--dry-run", action="store_true", help="Preview changes without modifying SQLite.")
    parser.add_argument("--confirm", action="store_true", help="Actually apply ownership assignment.")
    args = parser.parse_args()

    init_db()
    summary = get_legacy_ownership_summary()

    if args.list or not args.user_id:
        print(json.dumps(summary, indent=2))
        if not args.user_id:
            return

    if args.dry_run or not args.confirm:
        print("\n[DRY RUN] No rows modified. Pass --confirm to assign legacy rows with user_id IS NULL to:", args.user_id)
        print("Current unclaimed counts:", summary["tables"])
        return

    updated = claim_legacy_records(args.user_id, tables=args.tables)
    print("Assigned legacy records to user_id:", args.user_id)
    print("Updated counts:", json.dumps(updated, indent=2))


if __name__ == "__main__":
    main()
