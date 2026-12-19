"use client";
import React from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { LogOut, User } from "lucide-react";
import LogoutButton from "./logout-button";
import { useCurrentUser } from "../hooks/use-current-user";

const UserButton = () => {

  const user = useCurrentUser()
  if (!user) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Account menu">
        <span className="relative inline-flex rounded-full">
          <Avatar>
            <AvatarImage src={user?.image ?? undefined} alt={user?.name ?? ""} />
            <AvatarFallback className="bg-red-500">
              <User className="text-white" />
            </AvatarFallback>
          </Avatar>
        </span>
      </DropdownMenuTrigger>

    <DropdownMenuContent align="end" className="max-w-[min(18rem,calc(100vw-2rem))]">
      <DropdownMenuLabel className="whitespace-normal break-words">
        {user.name || user.email || "Signed-in account"}
        {user.name && user.email && <span className="block text-xs font-normal text-muted-foreground">{user.email}</span>}
      </DropdownMenuLabel>
      <DropdownMenuSeparator/>
        <LogoutButton>
            <DropdownMenuItem>
                <LogOut className="h-4 w-4 mr-2"/>
                Sign out
            </DropdownMenuItem>
        </LogoutButton>
    </DropdownMenuContent>

    </DropdownMenu>
  );
};

export default UserButton;
