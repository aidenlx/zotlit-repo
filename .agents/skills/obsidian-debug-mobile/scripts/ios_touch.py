def place_at(points, ms: float):
    for (start, *a), (end, *b) in zip(points, points[1:]):
        if ms < end:
            share = max(ms - start, 0) / (end - start)
            return [p + (q - p) * share for p, q in zip(a, b)]
    return points[-1][1:]


class Fingers:
    def __init__(self, fingers):
        self.waiting = dict(enumerate(fingers))
        self.down = {}

    def active(self) -> bool:
        return bool(self.waiting or self.down)

    def report(self, ms: float):
        """Gives (identity, place, touches) of each finger. A report can come a frame late, and a fast finger is then far along its path, so each finger goes down at its first point."""
        contacts = []
        for identity, points in list(self.down.items()):
            lifts = ms >= points[-1][0]
            contacts.append((identity, place_at(points, ms), not lifts))
            if lifts:
                del self.down[identity]
        for identity, points in list(self.waiting.items()):
            if ms >= points[0][0]:
                self.down[identity] = self.waiting.pop(identity)
                contacts.append((identity, points[0][1:], True))
        return contacts
