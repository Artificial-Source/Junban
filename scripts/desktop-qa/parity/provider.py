"""A draft provider selection must work without a key or provider network access."""

from drive import H

H.size(1440, 900)
H.media("active", "reduce")
H.open("/settings/appearance")
H.wait("radio", "Dark")
for _ in range(4):
    current = next(
        n
        for n in ("System", "Light", "Dark", "Nord")
        if H.call(dict(action="state", role="radio", name=n))[0]["checked"] in (True, "true")
    )
    if current == "Dark":
        break
    H.tab("radio", current)
    H.key("ArrowLeft" if current == "Nord" else "ArrowRight")
    H.wait("radio", "Dark")
start = H.info()
assert "dark" in start["theme"] and start["forced"] and start["reduced"], start
H.open("/settings/ai")
H.wait("combobox", "Provider")
H.tab("combobox", "Provider")
H.key("ArrowDown")
H.key("Enter")
import time

for _ in range(25):
    tree = H.tree()
    if "Capabilities:" in tree:
        break
    time.sleep(0.1)
assert "Capabilities:" in tree, tree
selected = next(
    line.strip() for line in tree.splitlines() if "option" in line and "[selected]" in line
)
assert "None (disabled)" not in selected, selected
end = H.info()
H.save("1440-dark-active-reduce", "provider-priority", start, end, selected)
H.shot("provider-priority")
print("PROVIDER draft selected:", selected, flush=True)
