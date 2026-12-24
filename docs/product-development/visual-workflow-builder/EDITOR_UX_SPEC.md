# Editor experience

Workflow actions above a searchable node library, interactive canvas, and selected-node inspector. Distinguish scheduling edges from data mappings. Provide keyboard equivalents, narrow-screen controls, JSON editing, validation feedback, and distinct save, publish, and run states.

Open **Workflows**, select a workflow, then choose **Open visual editor**. Use **Workflow inputs**
to edit the input declaration. Add steps through the node library and connect prerequisites by
dragging handles or using the keyboard dependency controls. The inspector's mapping selector lists
workflow inputs and outputs from upstream steps. Select **Save draft**, **Publish**, and **Run vN**
to execute an immutable version. The published version view offers an explicit **Edit from version**
action for historical versions.

In the selected-node inspector, use **Duplicate node** to copy the configuration and incoming
connections to a new card. Existing consumers keep their original mappings. Edit **Node ID**
to change an identifier and move its dependencies, output references, and position together.
Each command can be undone and redone. Save the draft to persist the change and publish to
create a new immutable version.

Fit View waits for the canvas and all cards to have dimensions. A saved layout stores card
positions. React Flow derives dimensions and edges when the editor reopens.
