from __future__ import annotations

import argparse
import time

from app.main import process_next_review_job, recover_stale_review_jobs, seed_database


def main() -> int:
    parser = argparse.ArgumentParser(description="Qadam durable review-job worker")
    parser.add_argument("--once", action="store_true", help="Process no more than one queued review job")
    parser.add_argument("--poll-seconds", type=float, default=2.0, help="Idle wait for daemon mode")
    args = parser.parse_args()
    if args.poll_seconds <= 0:
        parser.error("--poll-seconds must be greater than zero")
    seed_database()
    recover_stale_review_jobs()
    while True:
        job_id = process_next_review_job()
        if args.once:
            return 0
        if job_id is None:
            time.sleep(args.poll_seconds)


if __name__ == "__main__":
    raise SystemExit(main())