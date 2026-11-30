import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { OnboardingStartPage } from './onboarding-start.page';

const routes: Routes = [
  {
    path: '',
    component: OnboardingStartPage
  }
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule],
})
export class OnboardingStartPageRoutingModule {}
