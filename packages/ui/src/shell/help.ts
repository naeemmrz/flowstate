import { REPO_URL } from './version'

/** The user guide (a page in the repository's docs). */
export const USER_GUIDE_URL = `${REPO_URL}/blob/main/docs/user-guide.md`

export const openUserGuide = () => {
  window.open(USER_GUIDE_URL, '_blank', 'noopener,noreferrer')
}
