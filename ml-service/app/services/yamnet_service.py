"""YAMNet interface retained without downloading or loading unqualified artifacts.

Restore an independently reviewed offline model and loader under separate approval.
No generated labels or confidence scores substitute for unavailable inference.
"""
class YAMNetService:
    def __init__(self):
        self.model = None
        self.class_names = []

    @property
    def available(self):
        return False

    async def load(self):
        return False

    async def classify(self, audio_path: str) -> dict:
        return {"labels": [], "confidence_scores": [], "status": "unavailable",
                "reason": "YAMNet model has not been independently qualified"}
