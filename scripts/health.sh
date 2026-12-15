#!/bin/bash
# Prints the health report. Exit code 0 only when ready. Point an uptime monitor at the same URL.
curl -fsS "${1:-https://crm.example.com}/api/health" && echo
