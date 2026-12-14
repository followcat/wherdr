// ?task=: the files of the task's folder its To review row lists (pmTaskFiles.ts).
import { taskFiles } from '../../utils/pmTaskFiles'

export default defineApi(event => taskFiles(getQuery(event).task))
