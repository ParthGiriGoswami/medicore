import unittest
from services.analytics.clinical_analytics import (
    compute_operational_analytics,
    validate_synthetic_lab_dataset,
)


class TestClinicalAnalytics(unittest.TestCase):
    def test_validate_lab_dataset_quarantines_bad_units_and_missing_values(self):
        records = [
            {"record_id": "A1", "test_code": "HGB", "result_value": 14.0, "unit": "g/dL"},
            {"record_id": "A2", "test_code": "K", "result_value": 4.2, "unit": "mg/dL"},
            {"record_id": "A3", "test_code": "GLU", "result_value": None, "unit": "mg/dL"},
            {"record_id": "A4", "test_code": "UNKNOWN", "result_value": 10, "unit": "u"},
        ]
        res = validate_synthetic_lab_dataset(records)
        self.assertEqual(res["total_processed"], 4)
        self.assertEqual(res["valid_count"], 1)
        self.assertEqual(res["quarantined_count"], 3)

    def test_operational_analytics_computes_utilization_wait_and_turnaround(self):
        payload = {
            "appointments": [
                {
                    "status": "completed",
                    "department_name": "Cardiology",
                    "checked_in_at": "2026-12-01T10:00:00Z",
                    "encounter_started_at": "2026-12-01T10:15:00Z",
                },
                {"status": "cancelled", "department_name": "Cardiology"},
            ],
            "lab_orders": [
                {
                    "status": "completed",
                    "ordered_at": "2026-12-01T10:20:00Z",
                    "completed_at": "2026-12-01T11:20:00Z",
                }
            ],
            "patients": [{"dob": "1985-03-10"}, {"dob": "1950-01-01"}],
        }
        res = compute_operational_analytics(payload)
        self.assertEqual(res["utilization"]["utilization_rate_pct"], 50.0)
        self.assertEqual(res["wait_time"]["avg_wait_minutes"], 15.0)
        self.assertEqual(res["lab_turnaround"]["avg_turnaround_minutes"], 60.0)
        self.assertEqual(res["synthetic_population"]["consented_patient_count"], 2)


if __name__ == "__main__":
    unittest.main()
