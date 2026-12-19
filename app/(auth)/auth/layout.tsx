import React from 'react'

const AuthLayout = ({children}:{children:React.ReactNode}) => {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-zinc-800 px-4 py-6 sm:gap-6">
        {children}
    </main>
  )
}

export default AuthLayout
