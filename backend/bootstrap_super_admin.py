"""
bootstrap_super_admin.py - Safe Super Admin bootstrap utility for ProofHire.

Creates or promotes a single specified user in SQLite `app_users` to `super_admin`
without affecting any other existing users or legacy records.

Examples:
  python bootstrap_super_admin.py --email admin@company.com --name "Jane Admin"
  python bootstrap_super_admin.py --user-id <supabase-uuid> --email admin@company.com
"""

import argparse
import json
from database import bootstrap_super_admin, init_db


def main() -> None:
    parser = argparse.ArgumentParser(description="Bootstrap a ProofHire Super Admin user.")
    parser.add_argument("--email", type=str, help="Email address of the Super Admin user (matches Supabase Auth email).")
    parser.add_argument("--user-id", type=str, help="Optional Supabase user UUID (`sub` claim).")
    parser.add_argument("--name", type=str, default="Super Admin", help="Full name for the user profile.")
    args = parser.parse_args()

    if not args.email and not args.user_id:
        parser.error("Specify --email and/or --user-id.")

    init_db()
    user = bootstrap_super_admin(
        email=args.email,
        supabase_user_id=args.user_id,
        full_name=args.name,
    )
    print("Bootstrapped Super Admin:")
    print(json.dumps(user, indent=2))


if __name__ == "__main__":
    main()
