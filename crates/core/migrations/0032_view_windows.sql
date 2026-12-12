-- Review of 2026-12-12: "views at 2 h / 24 h" were the highest reading before 3 h / 26 h, however
-- early. They are read again from the stored readings inside a real window (1.5 to 3 h, 20 to 30 h).
UPDATE autopilot_log SET views_2h = NULL, views_24h = NULL;
