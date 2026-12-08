import { REPO_URL } from './version'

/** The user guide (a page in the repository's docs). */
export const USER_GUIDE_URL = `${REPO_URL}/blob/main/docs/user-guide.md`

export const openUserGuide = () => {
  window.open(USER_GUIDE_URL, '_blank', 'noopener,noreferrer')
}

/** The words FlowState uses, one or two lines each (Help, Concepts). */
export const CONCEPTS: { term: string; text: string }[] = [
  {
    term: 'Sample',
    text: 'One FCS file: its events (cells) and the parameters (channels) measured on each.',
  },
  {
    term: 'Group',
    text: 'Samples analysed together. They share one gate tree, compensation and axis scales. Make groups in Workspace, or drop a folder: it becomes a group.',
  },
  {
    term: 'Gate and population',
    text: 'A gate is a shape drawn on a plot in Gating; the events inside it are a population. Gates drawn on a population make its child populations, so the tree is the gating hierarchy.',
  },
  {
    term: 'Compensation and scales',
    text: 'Compensate holds the spillover matrix (from the file, or one you edit) and how each axis is scaled: Linear, Log, Logicle, Biexponential or Arcsinh.',
  },
  {
    term: 'Preset',
    text: 'A saved gate tree (Gating, More, "Save as gating preset…") to apply to another group or project.',
  },
  {
    term: 'Table',
    text: 'In the Table editor, one row per sample and one column per statistic (count, % of parent, median…) of a population. Export as CSV.',
  },
  {
    term: 'Layout',
    text: 'A page in the Layout editor with plots, tables, charts and text, exported as PDF, PNG or SVG. A page can repeat for every sample.',
  },
  {
    term: 'Run',
    text: 'A job in Advanced analysis (FlowSOM clustering, UMAP or t-SNE, differential tests) on the samples and population you choose. Its results stay with the project.',
  },
  {
    term: 'Tutorials',
    text: 'Two step-by-step analyses with public data (conventional flow and mass cytometry) are in the user guide. "Try with sample data" in Workspace loads their files.',
  },
]
