import { XIcon } from "lucide-react"

const hoverIconClassName = 'text-muted-foreground group-hover:text-foreground group-focus-visible:text-foreground'

export function EventCalendarCloseIcon() {
  return (
    <XIcon className={`size-5 ${hoverIconClassName}`} />
  )
}
